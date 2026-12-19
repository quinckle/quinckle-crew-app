// GENERATED from the backend src/services/pricing-core.ts by scripts/station-pricing-copy.mjs.
// Do not edit here: change the backend file and regenerate (desktop/STATION.md §6).
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var pricing_core_exports = {};
__export(pricing_core_exports, {
  apportion: () => apportion,
  priceBill: () => priceBill,
  r: () => r,
  r2: () => r2
});
module.exports = __toCommonJS(pricing_core_exports);
function apportion(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => total * w / sum);
  const out = raw.map((x) => Math.floor(x));
  let rem = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rem > 0 && order.length > 0; k++, rem--) {
    const idx = order[k % order.length].i;
    out[idx] = (out[idx] ?? 0) + 1;
  }
  return out;
}
function r(n) {
  return Math.round(n);
}
function r2(n) {
  return Math.round(n * 100) / 100;
}
function priceBill(input, ctx) {
  const { taxConfig, overrideByCharge, carriesSessionCharges, coverCount } = ctx;
  const scopedCharges = ctx.charges;
  const subtotal = r(Math.max(0, input.subtotal));
  const discount = r(Math.min(Math.max(0, input.discountAmount ?? 0), subtotal));
  const tip = r(Math.max(0, input.tipAmount ?? 0));
  const optedOutIds = new Set(input.chargeOptOuts?.chargeIds ?? []);
  const FLAT_TYPES = /* @__PURE__ */ new Set(["FIXED_PER_TABLE", "FIXED_PER_ORDER", "FIXED_PER_PERSON"]);
  const perSessionOf = (c) => !c.isVariable && c.frequency === "PER_ORDER" ? "PER_ORDER" : "PER_SESSION";
  const covers = Math.max(1, coverCount ?? 1);
  const pricesIncludeTax = !!taxConfig?.pricesIncludeTax;
  const discountBeforeTax = taxConfig?.discountBeforeTax !== false;
  const taxDiscount = discountBeforeTax ? discount : 0;
  const chargeLines = [];
  let chargesTotal = 0;
  const taxableBase = subtotal - taxDiscount;
  let runningBase = taxableBase;
  let followTotalExcl = 0;
  let followTotalIncl = 0;
  let exemptTotal = 0;
  const fixedByRateExcl = /* @__PURE__ */ new Map();
  const fixedByRateIncl = /* @__PURE__ */ new Map();
  for (const c of scopedCharges) {
    const allowOptOut = c.allowOptOut !== false;
    const optedOut = allowOptOut && optedOutIds.has(c.id);
    const base = c.applyOn === "SUBTOTAL_PLUS_CHARGES" ? runningBase : taxableBase;
    const frequency = perSessionOf(c);
    const alreadyCollected = (FLAT_TYPES.has(c.type) || c.isVariable) && frequency === "PER_SESSION" && !carriesSessionCharges;
    let amount = 0;
    if (!optedOut && !alreadyCollected) {
      const v = c.isVariable ? overrideByCharge.get(c.id) ?? 0 : Number(c.value);
      if (c.isVariable) {
        amount = r(Math.max(0, v));
      } else if (c.type === "PERCENT_SUBTOTAL") {
        amount = r(base * v / 100);
      } else if (c.type === "FIXED_PER_TABLE" || c.type === "FIXED_PER_ORDER") {
        amount = r(v);
      } else if (c.type === "FIXED_PER_PERSON") {
        amount = r(v * covers);
      }
    }
    const treatment = c.taxTreatment === "FIXED_RATE" || c.taxTreatment === "EXEMPT" ? c.taxTreatment : "FOLLOW_ITEMS";
    const includesTax = c.priceIncludesTax == null ? pricesIncludeTax : !!c.priceIncludesTax;
    const fixedRate = treatment === "FIXED_RATE" ? Math.max(0, Math.round(Number(c.taxRatePercent ?? 0))) : null;
    chargeLines.push({
      id: c.id,
      name: c.name,
      type: c.type,
      value: Number(c.value),
      applyOn: c.applyOn,
      amount,
      optedOut,
      isVariable: !!c.isVariable,
      taxTreatment: treatment,
      taxRate: treatment === "EXEMPT" ? 0 : fixedRate,
      includesTax: treatment === "EXEMPT" ? false : includesTax,
      frequency
    });
    if (!optedOut) {
      chargesTotal += amount;
      runningBase += amount;
      if (treatment === "EXEMPT") {
        exemptTotal += amount;
      } else if (treatment === "FIXED_RATE") {
        const bucket = includesTax ? fixedByRateIncl : fixedByRateExcl;
        bucket.set(fixedRate, (bucket.get(fixedRate) ?? 0) + amount);
      } else if (includesTax) {
        followTotalIncl += amount;
      } else {
        followTotalExcl += amount;
      }
    }
  }
  const tax = {
    registered: !!taxConfig?.gstRegistered,
    rate: taxConfig?.taxRate ?? 0,
    amount: 0,
    cgst: 0,
    sgst: 0
  };
  let taxLines = [];
  const splitLine = (rate, gross, inclusive) => {
    if (rate <= 0) return { rate, taxableValue: gross, cgst: 0, sgst: 0, amount: 0 };
    let half;
    let taxableValue;
    if (inclusive) {
      half = r2(gross * rate / (100 + rate) / 2);
      taxableValue = r2(gross - half * 2);
    } else {
      half = r2(gross * rate / 200);
      taxableValue = gross;
    }
    return { rate, taxableValue, cgst: half, sgst: half, amount: r2(half * 2) };
  };
  let taxOnTop = 0;
  if (tax.registered) {
    const perItem = (input.taxableItems ?? []).filter((i) => i.taxableValue > 0);
    const grossExcl = /* @__PURE__ */ new Map();
    const grossIncl = /* @__PURE__ */ new Map();
    const add = (m, rate, amt) => {
      if (amt === 0) return;
      m.set(rate, (m.get(rate) ?? 0) + amt);
    };
    const itemsBucket = pricesIncludeTax ? grossIncl : grossExcl;
    if (perItem.length > 0) {
      const defaultRate = tax.rate;
      const resolveRate = (it) => {
        const cat = it.taxCategory;
        if (cat === "EXEMPT" || cat === "NIL" || cat === "NON_GST") return 0;
        return Math.max(0, Math.round(it.taxRatePercent ?? defaultRate));
      };
      const grossByRate = /* @__PURE__ */ new Map();
      let captured = 0;
      for (const it of perItem) {
        const rate = resolveRate(it);
        grossByRate.set(rate, (grossByRate.get(rate) ?? 0) + it.taxableValue);
        captured += it.taxableValue;
      }
      const residual = r(subtotal - captured);
      if (residual > 0) grossByRate.set(defaultRate, (grossByRate.get(defaultRate) ?? 0) + residual);
      const rates = [...grossByRate.keys()];
      const gross = rates.map((rt) => grossByRate.get(rt));
      const discByRate = apportion(taxDiscount, gross);
      const net = gross.map((g, i) => g - discByRate[i]);
      const weights = net.some((n) => n > 0) ? net : gross;
      const followExclByRate = apportion(followTotalExcl, weights);
      const followInclByRate = apportion(followTotalIncl, weights);
      rates.forEach((rt, i) => {
        add(itemsBucket, rt, net[i]);
        add(grossExcl, rt, followExclByRate[i]);
        add(grossIncl, rt, followInclByRate[i]);
      });
    } else if (tax.rate > 0) {
      add(itemsBucket, tax.rate, taxableBase);
      add(grossExcl, tax.rate, followTotalExcl);
      add(grossIncl, tax.rate, followTotalIncl);
    }
    for (const [rt, amt] of fixedByRateExcl) add(grossExcl, rt, amt);
    for (const [rt, amt] of fixedByRateIncl) add(grossIncl, rt, amt);
    const byRate = /* @__PURE__ */ new Map();
    const absorb = (line, addsOnTop) => {
      if (addsOnTop) taxOnTop = r2(taxOnTop + line.amount);
      const cur = byRate.get(line.rate);
      if (!cur) {
        byRate.set(line.rate, { ...line });
        return;
      }
      cur.taxableValue = r2(cur.taxableValue + line.taxableValue);
      cur.cgst = r2(cur.cgst + line.cgst);
      cur.sgst = r2(cur.sgst + line.sgst);
      cur.amount = r2(cur.cgst + cur.sgst);
    };
    for (const [rt, amt] of grossExcl) absorb(splitLine(rt, amt, false), true);
    for (const [rt, amt] of grossIncl) absorb(splitLine(rt, amt, true), false);
    taxLines = [...byRate.values()].filter((l) => l.taxableValue > 0 || l.amount > 0).sort((a, b) => a.rate - b.rate);
    tax.amount = r2(taxLines.reduce((s, l) => s + l.amount, 0));
    tax.cgst = r2(taxLines.reduce((s, l) => s + l.cgst, 0));
    tax.sgst = r2(taxLines.reduce((s, l) => s + l.sgst, 0));
  }
  const exact = subtotal - discount + chargesTotal + tip + taxOnTop;
  const total = r(exact);
  const roundOff = r2(total - exact);
  return {
    subtotal,
    discount,
    discountNote: input.discountNote ?? null,
    appliedOfferId: input.appliedOfferId ?? null,
    charges: chargeLines,
    chargesTotal,
    tax,
    taxLines,
    tip,
    taxOnTop,
    coverCount,
    roundOff,
    total,
    currency: "INR"
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  apportion,
  priceBill,
  r,
  r2
});
