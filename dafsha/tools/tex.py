import numpy as np; from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as nd
N=512; R=np.random.default_rng(7); yy,xx=np.mgrid[0:N,0:N]
def fbm(b=1.8,s=0,ax=1,ay=1,lo=1):
    r=np.random.default_rng(s); f=np.fft.fftfreq(N)*N; q=np.hypot(f[:,None]*ay,f[None,:]*ax); q[q<lo]=1e9
    a=np.fft.ifft2(np.fft.fft2(r.normal(size=(N,N)))/q**b).real; a-=a.mean(); return a/a.std()
def nz(a,l=-2.2,h=2.2): return np.clip((a-l)/(h-l),0,1)
def col(v,a,b): v=v[...,None]; return np.array(a)*(1-v)+np.array(b)*v
def warp(a,dx,dy): return nd.map_coordinates(a,[(yy+dy)%N,(xx+dx)%N],order=1,mode='wrap')
def vor(n,s,jx=1,jy=1):
    r=np.random.default_rng(s);p=r.random((n,2))*N;from_=np.vstack([p+[i*N,j*N] for i in(-1,0,1) for j in(-1,0,1)])
    from scipy.spatial import cKDTree; d,i=cKDTree(from_*[jy,jx]).query(np.stack([yy.ravel()*jy,xx.ravel()*jx],1),k=2); return d[:,0].reshape(N,N),d[:,1].reshape(N,N),(i[:,0]%n).reshape(N,N)
def shade(h,k=1.6):
    gx=np.roll(h,-1,1)-np.roll(h,1,1);gy=np.roll(h,-1,0)-np.roll(h,1,0); return np.clip(1+(gx+gy)*k,.55,1.4)
L={}
def put(k,a): L[k]=np.clip(a,0,1)
f1,f2,f3,f4=[fbm(1.5,i) for i in(1,2,3,4)];g1=fbm(.7,9,lo=20);g0=fbm(.4,10,lo=60)
# 0 rock
h=1-np.abs(fbm(1.45,11))*.55; h=np.minimum(h,1-np.abs(fbm(1.35,12))*.32); h=nz(h+f1*.22+g1*.06,-.6,1.3); put('rock',col(h,(.36,.33,.31),(.93,.9,.87))*shade(h)[...,None])
# 1 strata
y2=(yy+warp(f1,0,0)*7+f2*3); b=np.zeros((N,N)); r=np.random.default_rng(5)
for m in(2,3,5,8,13,21,34,55): b+=np.sin(y2/N*2*np.pi*m+r.random()*6)*r.uniform(.5,1)/m**.28
b=nz(b/b.std()+g1*.22+f3*.35); cr=nz(fbm(1.3,14,ax=.35,ay=3.0),-2,-1); c=col(b,(.56,.40,.36),(1,.93,.84)); red=nz(np.sin(y2/N*2*np.pi*4+1)+f4*.5,.5,1.6)[...,None]; c=c*(1-red*.35)+np.array((.80,.47,.38))*red*.35
put('strata',c*shade(b,.9)[...,None]*(.6+.4*cr)[...,None])
# 2 sand
rp=np.sin((yy*1.0+xx*.0+f1*16)/N*2*np.pi*26)*nz(f2,-1,2)*.5; h=nz(rp+f3*.4+g0*.2); put('sand',col(h,(.76,.73,.70),(.97,.95,.92)))
# 3 ashlar
def masonry(rows,s,mort,ero=1.0,vary=.2,wmin=.7,wmax=1.5,pal=((.62,.60,.57),(.98,.96,.92))):
    r=np.random.default_rng(s); H=N//rows; h=np.zeros((N,N));v=np.zeros((N,N)); wy=f1*1.5*ero; wx=f2*1.5*ero
    for i in range(rows):
        x=0;xs=[]
        while x<N-H*wmin: xs.append(x); x+=int(H*r.uniform(wmin,wmax)*1.4)
        off=r.integers(0,N)
        for j,a in enumerate(xs):
            b_=xs[j+1] if j+1<len(xs) else N
            Y=(yy+wy)%N;X=(xx+wx+off)%N; m=(Y>=i*H)&(Y<(i+1)*H)&(X>=a)&(X<b_)
            d=np.minimum(np.minimum(Y-i*H,(i+1)*H-Y),np.minimum(X-a,b_-X)); h=np.where(m,np.clip(d/mort,0,1),h); v=np.where(m,r.random(),v)
    t=h*(.72+vary*(v-.5)*2)+(g1*.05+f3*.05)*h+.08; q=nz(t,0,1.05); return col(q,(.40,.37,.34),pal[1])*shade(nd.gaussian_filter(h,1,mode='wrap'),.35)[...,None]
put('ashlar',masonry(8,3,5,1.4))
# 4 plaster
h=nz(f1*.5+f2*.3+g0*.25+g1*.2,-2.5,1.8); dr=nz(fbm(1.4,21,ax=3,ay=.3),-2.4,.3); put('plaster',col(h*.6+.4*dr,(.70,.68,.65),(1,.99,.97)))
# 5 wood planks
c=np.zeros((N,N,3)); r=np.random.default_rng(8); gr=nz(fbm(1.0,22,ax=6,ay=.25,lo=2)); w=N//8
for i in range(8):
    m=(xx//w)==i; v=r.uniform(.78,1.08); g=np.roll(gr,r.integers(0,N),0); e=np.clip(np.minimum(xx%w,w-1-xx%w)/3,0,1); q=(.35+.65*g)*(.35+.65*e)*v; ey=r.integers(40,470); q=q*np.where(np.abs(yy-ey)<2,.5,1); c=np.where(m[...,None],col(np.clip(q,0,1),(.34,.26,.20),(1,.90,.78)),c)
put('wood',c)
# 6 gravel
d1,d2,i=vor(900,4); v=np.random.default_rng(3).random(900)[i]; e=np.clip((d2-d1)/5,0,1); sz=v>.55; h=np.where(sz,e*(.6+.4*v),.38+g1*.07); h=nz(h+f1*.08,0,1.1); put('gravel',col(h,(.50,.46,.42),(1,.97,.93))*shade(nd.gaussian_filter(h,1,mode='wrap'),.7)[...,None])
# 7 mosaic
n=64;s=N//n; ty,tx=yy//s,xx//s; r=np.random.default_rng(6); A=np.array([[.95,.91,.80],[.72,.27,.20],[.23,.36,.46],[.80,.60,.28],[.28,.25,.24]])
def motif(y,x):
    y,x=y%32,x%32; a,b=abs(x-15.5),abs(y-15.5); k=0
    if max(a,b)>14.6:k=4
    elif max(a,b)>12.6:k=1 if (x+y)%4<2 else 0
    elif max(a,b)>11.6:k=4
    elif abs(a+b-9)<1.1:k=2
    elif a+b<9 and abs(a-b)<1.1:k=3
    elif a+b<3:k=1
    elif a*a+b*b<30 and a+b<7:k=1 if (x//2+y//2)%2 else 3
    return k
M=np.array([[motif(y,x) for x in range(n)] for y in range(n)]); b=A[M]*r.uniform(.82,1.1,(n,n,1)); im=b[ty,tx]; e=np.clip(np.minimum(np.minimum(xx%s,s-1-xx%s),np.minimum(yy%s,s-1-yy%s))/1.4+.25,0,1); put('mosaic',(im*e[...,None]+np.array((.55,.50,.43))*(1-e[...,None]))*(.88+.12*nz(f1))[...,None])
# 8 city windows, 9 salt arched
def wins(kind):
    base=L['plaster']*np.array((1,.98,.94)) if kind=='c' else masonry(24,31,2,.5,.16)*1.02
    im=Image.fromarray(np.uint8(np.clip(base,0,1)*255)).resize((1024,1024)); d=ImageDraw.Draw(im); r=np.random.default_rng(2 if kind=='c' else 3)
    for j in range(2):
        for i in range(2):
            X,Y=i*512,j*512
            if kind=='c':
                w=[230,170,250,150][i+j*2];x0=X+256-w//2;y0=Y+130;y1=Y+330
                d.rectangle([x0-14,y0-14,x0+w+14,y1+22],fill=(214,206,192)); d.rectangle([x0,y0,x0+w,y1],fill=(44,58,68)); d.polygon([(x0,y0),(x0+w*.6,y0),(x0+w*.2,y1),(x0,y1)],fill=(82,102,114)); sh=[0,90,0,150][i+j*2]
                for q in range(0,sh,10): d.rectangle([x0,y0+q,x0+w,y0+q+6],fill=(196,190,178))
                d.line([(X+256,y0),(X+256,y1)],fill=(225,222,214),width=9); d.rectangle([x0-18,y1+14,x0+w+18,y1+28],fill=(150,142,130))
                if i^j: d.rectangle([X+400,Y+250,X+470,Y+300],fill=(222,222,218)); d.ellipse([X+412,Y+255,X+448,Y+295],fill=(120,122,122))
                d.rectangle([X,Y+488,X+512,Y+500],fill=(176,168,155))
            else:
                tri=(-150,0,150) if i==0 else (0,)
                for q in tri:
                    w=104;cx=X+256+q;y0=Y+150;y1=Y+400
                    d.pieslice([cx-w//2-18,y0-w//2-18,cx+w//2+18,y0+w//2+18],180,360,fill=(255,240,205)); d.rectangle([cx-w//2-18,y0,cx+w//2+18,y1+16],fill=(250,234,198))
                    d.pieslice([cx-w//2,y0-w//2,cx+w//2,y0+w//2],180,360,fill=(40,46,50)); d.rectangle([cx-w//2,y0,cx+w//2,y1],fill=(40,46,50)); d.rectangle([cx-w//2,y0+70,cx-4,y1],fill=(74,104,98)); d.rectangle([cx+4,y0+70,cx+w//2,y1],fill=(64,92,88))
                    for t in range(int(y0+80),y1,14): d.line([(cx-w//2+5,t),(cx+w//2-5,t)],fill=(48,72,68),width=4)
                    d.rectangle([cx-w//2-22,y1+8,cx+w//2+22,y1+24],fill=(200,182,146))
                d.rectangle([X,Y+470,X+512,Y+486],fill=(255,244,214)); d.rectangle([X,Y+486,X+512,Y+493],fill=(140,122,92))
    return np.asarray(im.resize((N,N),Image.LANCZOS))/255.
put('city',wins('c'));put('salt',wins('s'))
# 10 paving
d1,d2,i=vor(46,12); v=np.random.default_rng(4).random(46)[i]; e=np.clip((d2-d1+f1*1.5)/8,0,1); h=nz(e*(.7+.25*v)+f3*.06*e+g1*.04,0,1.02); put('pave',col(h,(.36,.33,.29),(1,.97,.92))*shade(nd.gaussian_filter(e,1,mode='wrap'),.3)[...,None])
# 11 salt crystals
d1,d2,i=vor(70,15); e=np.clip((d2-d1)/20,0,1); h=nz((1-e)*.6+f1*.12+np.abs(g1)*.12,0,1); put('crys',col(h,(.74,.84,.86),(1,1,1)))
# 12 grass / shrub ground
h=nz(g1*.5+f1*.6+g0*.3); put('grass',col(h,(.40,.42,.30),(1,.98,.80)))
# 13 shemagh cloth
q=32; u=(xx%q)/q-.5;v=(yy%q)/q-.5; a=((np.abs(u)+np.abs(v)<.42)&(np.abs(np.abs(u)-np.abs(v))>.05))|((np.abs(u)>.46)|(np.abs(v)>.46)); w=(.9+.1*np.sin(xx*1.6)*np.sin(yy*1.6))[...,None]; put('cloth',np.where(a[...,None],np.array((.78,.10,.12)),np.array((.97,.95,.92)))*w)
# 14 foliage
d1,d2,i=vor(1500,19); v=np.random.default_rng(5).random(1500)[i]; h=nz((1-d1/11)*(.35+.65*v)+f1*.1,0,1); put('leaf',col(h,(.20,.24,.14),(1,1,.82)))
# 15 basalt masonry
b=masonry(10,41,6,2.4,.3,.5,1.3); po=nz(g0,1.4,2.2)[...,None]; put('basalt',b*(1-po*.5))
import os,io
os.makedirs('tx',exist_ok=True); S=Image.new('RGB',(4*260,4*260))
for j,(k,a) in enumerate(L.items()):
    im=Image.fromarray(np.uint8(np.clip(a,0,1)*255)); im.save(f'tx/{j:02d}_{k}.webp',quality=80,method=6); S.paste(im.resize((256,256)),(j%4*260,j//4*260))
S.save('tx.jpg'); print({k:np.round(a.mean((0,1)),2).tolist() for k,a in L.items()}); print(sum(os.path.getsize('tx/'+f) for f in os.listdir('tx')))
