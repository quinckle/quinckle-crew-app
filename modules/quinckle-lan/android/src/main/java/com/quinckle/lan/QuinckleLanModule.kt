package com.quinckle.lan

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * HTTP to the venue's main station over the Wi-Fi (or cable), whatever Android
 * thinks of that network.
 *
 * When a Wi-Fi has no internet, Android sends all app traffic over mobile data
 * and may drop the Wi-Fi. Asking for the Wi-Fi as such (requestNetwork) keeps
 * it up, and opening the connection on it sends the request there.
 *
 * Only private addresses over plain http, so this can never be used to send
 * anything outside the building.
 */
class QuinckleLanModule : Module() {
  private val pool = Executors.newCachedThreadPool()
  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()

  @Volatile private var lan: Network? = null
  private var found = CountDownLatch(1)
  private var callback: ConnectivityManager.NetworkCallback? = null
  private val letGo = Runnable { release() }

  private val manager: ConnectivityManager?
    get() = appContext.reactContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  override fun definition() = ModuleDefinition {
    Name("QuinckleLan")

    AsyncFunction("request") { url: String, method: String, headers: Map<String, String>, body: String?, timeoutMs: Int, promise: Promise ->
      pool.execute {
        try {
          promise.resolve(send(url, method, headers, body, timeoutMs))
        } catch (e: Throwable) {
          promise.reject(CodedException("LAN_REQUEST_FAILED", e.message ?: "The request failed", e))
        }
      }
    }

    OnDestroy {
      main.removeCallbacks(letGo)
      release()
      pool.shutdownNow()
    }
  }

  private fun send(rawUrl: String, method: String, headers: Map<String, String>, body: String?, timeoutMs: Int): Map<String, Any> {
    val url = URL(rawUrl)
    require(url.protocol == "http" && isPrivate(url.host)) { "Only addresses on the venue's own network" }
    val network = hold()
    val conn = (network?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
    try {
      conn.requestMethod = method
      conn.connectTimeout = minOf(timeoutMs, CONNECT_TIMEOUT_MS)
      conn.readTimeout = timeoutMs
      conn.instanceFollowRedirects = false
      conn.useCaches = false
      // A reused connection that died with the router would fail the next call.
      conn.setRequestProperty("Connection", "close")
      headers.forEach { (name, value) -> conn.setRequestProperty(name, value) }
      if (body != null) {
        conn.doOutput = true
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      }
      val status = conn.responseCode
      val stream = if (status >= 400) conn.errorStream else conn.inputStream
      val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
      return mapOf("status" to status, "body" to text)
    } finally {
      conn.disconnect()
    }
  }

  /** The Wi-Fi or cable network, kept up while it is in use. Null = none right now. */
  private fun hold(): Network? {
    main.removeCallbacks(letGo)
    main.postDelayed(letGo, IDLE_MS)
    val waitFor: CountDownLatch
    synchronized(lock) {
      if (callback == null) {
        val cm = manager ?: return null
        val cb = object : ConnectivityManager.NetworkCallback() {
          override fun onAvailable(network: Network) { lan = network; found.countDown() }
          override fun onLost(network: Network) { if (lan == network) lan = null }
        }
        val request = NetworkRequest.Builder()
          .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
          .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
          .build()
        found = CountDownLatch(1)
        try {
          cm.requestNetwork(request, cb)
          callback = cb
        } catch (e: RuntimeException) {
          return null // too many requests, or not allowed: use the normal route
        }
      }
      waitFor = found
    }
    if (lan == null) waitFor.await(FIND_MS, TimeUnit.MILLISECONDS)
    return lan
  }

  private fun release() {
    synchronized(lock) {
      callback?.let { cb -> try { manager?.unregisterNetworkCallback(cb) } catch (_: RuntimeException) { } }
      callback = null
      lan = null
    }
  }

  private fun isPrivate(host: String): Boolean {
    if (!IPV4.matches(host)) return false
    val address = InetAddress.getByName(host)
    return address is Inet4Address && address.isSiteLocalAddress
  }

  private companion object {
    const val CONNECT_TIMEOUT_MS = 3_000
    const val FIND_MS = 1_500L
    const val IDLE_MS = 90_000L
    val IPV4 = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")
  }
}
