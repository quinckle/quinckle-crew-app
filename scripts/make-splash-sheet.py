"""
Renders assets/images/splash-q-sheet.webp: the Q's outline drawing itself, as a
grid of 60 pictures. components/splash/LogoIntro.tsx steps through them.
Run from the app folder: needs only Pillow. The Partner and Crew apps use the
same file.

    python3 scripts/make-splash-sheet.py

If the grid or the box changes, update LogoIntro.tsx too.
"""
import math
import os
from PIL import Image, ImageDraw

OUT = 'assets/images/splash-q-sheet.webp'
COLS, ROWS, CELL, SS = 10, 6, 240, 4  # CELL in px, SS = supersampling
BOX, MID = 320, (162, 170.5)          # the square each picture covers, in the Q's own units
COLOR = (243, 93, 59)
C=(160,159)
def arc(a,b,r,ccw):
    # arc through the true centre for a,b,r (large arc)
    mx,my=(a[0]+b[0])/2,(a[1]+b[1])/2;dx,dy=b[0]-a[0],b[1]-a[1];q=math.hypot(dx,dy);h=math.sqrt(max(0,r*r-q*q/4))
    cs=[(mx-dy*h/q,my+dx*h/q),(mx+dy*h/q,my-dx*h/q)]
    c=min(cs,key=lambda c:math.dist(c,C));A=math.atan2(a[1]-c[1],a[0]-c[0]);B=math.atan2(b[1]-c[1],b[0]-c[0])
    if ccw:
        while B>=A:B-=2*math.pi
    else:
        while B<=A:B+=2*math.pi
    n=160;return [(c[0]+r*math.cos(A+(B-A)*i/n),c[1]+r*math.sin(A+(B-A)*i/n)) for i in range(n+1)]
pts=arc((296,199),(181,299.4),142,True)+[(190,324),(226,324)]+arc((177,212),(210,139),54,False)+[(283,290),(306,278)]+arc((236,133),(153,238.7),80,True)+arc((167,269),(268,141),110,False)+[(296,199)]
cum=[0]
for a,b in zip(pts,pts[1:]):cum.append(cum[-1]+math.dist(a,b))
# Nearly even speed: a pen that races through the big curve looks like a stutter.
ease=lambda n:.6*n+.4*n*n*(3-2*n)
def picture(done):
    k=CELL*SS/BOX
    T=[((x-MID[0]+BOX/2)*k,(y-MID[1]+BOX/2)*k) for x,y in pts]
    M=Image.new('L',(CELL*SS,CELL*SS),0);L=done*cum[-1];seg=[T[0]]
    for i in range(1,len(pts)):
        if cum[i]<=L:seg.append(T[i])
        else:
            f=(L-cum[i-1])/(cum[i]-cum[i-1]);seg.append((T[i-1][0]+(T[i][0]-T[i-1][0])*f,T[i-1][1]+(T[i][1]-T[i-1][1])*f));break
    ImageDraw.Draw(M).line(seg,fill=255,width=round(5*k),joint='curve')
    return M.resize((CELL,CELL),Image.LANCZOS)

N=COLS*ROWS
mask=Image.new('L',(COLS*CELL,ROWS*CELL),0)
for i in range(N):mask.paste(picture(ease((i+1)/N)),(i%COLS*CELL,i//COLS*CELL))
sheet=Image.new('RGBA',mask.size,COLOR+(0,));sheet.putalpha(mask)
sheet.save(OUT,quality=80,method=4,exact=True)
print(N,'pictures',os.path.getsize(OUT)//1024,'KB')
