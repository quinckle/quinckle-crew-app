"""
Renders the two pictures of components/ui/LogoLoader.tsx:

  loader-q-line.webp     a short orange line running round the Q's outline, as
                         a grid of 108 pictures, one per screen refresh (1.8 s)
  loader-q-outline.webp  the faint whole outline that stays still under it

Run from the app folder: needs only Pillow. The Partner and Crew apps use the
same files. If the grid changes, update LogoLoader.tsx too.

    python3 scripts/make-loader-sheet.py
"""
import math
import os
from PIL import Image, ImageDraw

COLS, ROWS, CELL, SS = 12, 9, 176, 4  # CELL in px, SS = supersampling
BOX, MID = 320, (162, 170.5)          # the square each picture covers, in the Q's own units
LINE, LENGTH = 7, .22                 # line width, and its length as a share of the outline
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
TOTAL=cum[-1]
def at(d):
    for i in range(1,len(pts)):
        if cum[i]>=d:
            f=(d-cum[i-1])/(cum[i]-cum[i-1]);return (pts[i-1][0]+(pts[i][0]-pts[i-1][0])*f,pts[i-1][1]+(pts[i][1]-pts[i-1][1])*f)
    return pts[-1]
def stretch(a,b):
    return [at(a)]+[p for p,c in zip(pts,cum) if a<c<b]+[at(b)]
def picture(lines,size):
    k=size*SS/BOX;M=Image.new('L',(size*SS,size*SS),0);d=ImageDraw.Draw(M);r=LINE*k/2
    for line in lines:
        T=[((x-MID[0]+BOX/2)*k,(y-MID[1]+BOX/2)*k) for x,y in line]
        d.line(T,fill=255,width=round(2*r),joint='curve')
        for x,y in (T[0],T[-1]):d.ellipse((x-r,y-r,x+r,y+r),fill=255)
    return M.resize((size,size),Image.LANCZOS)
def save(mask,colour,name):
    im=Image.new('RGBA',mask.size,colour+(0,));im.putalpha(mask)
    out='assets/images/'+name;im.save(out,quality=80,method=4,exact=True);print(name,im.size,os.path.getsize(out)//1024,'KB')

mask=Image.new('L',(COLS*CELL,ROWS*CELL),0)
for i in range(COLS*ROWS):
    a=i/(COLS*ROWS)*TOTAL;b=a+LENGTH*TOTAL
    lines=[stretch(a,b)] if b<=TOTAL else [stretch(a,TOTAL),stretch(0,b-TOTAL)]
    mask.paste(picture(lines,CELL),(i%COLS*CELL,i//COLS*CELL))
save(mask,(243,93,59),'loader-q-line.webp')
save(picture([pts],CELL),(255,255,255),'loader-q-outline.webp')
