import sys,math,io,os,json,re,urllib.request as U
import numpy as np, rasterio, mgrs
from rasterio.warp import transform
from PIL import Image
from concurrent.futures import ThreadPoolExecutor as TP
from pts import P
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR',AWS_NO_SIGN_REQUEST='YES',CURL_CA_BUNDLE='/root/.ccr/ca-bundle.crt')
def grid(lat,lon,b,h,n):
    a=np.linspace(-h,h,n); X,Z=np.meshgrid(a,a) # rows=z
    t=math.radians(b); E=Z*math.sin(t)-X*math.cos(t); N=Z*math.cos(t)+X*math.sin(t)
    return lat+N/110900, lon+E/(111320*math.cos(math.radians(lat)))
def tile(z,x,y):
    f=f'dem/{z}_{x}_{y}.png'
    if not os.path.exists(f):
        os.makedirs('dem',exist_ok=True); d=U.urlopen(f'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png',timeout=30).read(); open(f,'wb').write(d)
    a=np.asarray(Image.open(f).convert('RGB')).astype(float); return a[...,0]*256+a[...,1]+a[...,2]/256-32768
def dem(k):
    lat,lon,b,h=P[k]; la,lo=grid(lat,lon,b,h,129); z=13 if h<5000 else 12; n=2**z*256
    x=(lo+180)/360*n-.5; r=np.radians(la); y=(1-np.arcsinh(np.tan(r))/math.pi)/2*n-.5
    x0,y0=int(x.min()//256),int(y.min()//256); x1,y1=int((x.max()+1)//256),int((y.max()+1)//256)
    M=np.vstack([np.hstack([tile(z,i,j) for i in range(x0,x1+1)]) for j in range(y0,y1+1)])
    x-=x0*256;y-=y0*256; xi=x.astype(int);yi=y.astype(int);fx=x-xi;fy=y-yi
    H=(M[yi,xi]*(1-fx)+M[yi,xi+1]*fx)*(1-fy)+(M[yi+1,xi]*(1-fx)+M[yi+1,xi+1]*fx)*fy
    np.save(f'h_{k}.npy',H); return H
MG=mgrs.MGRS()
def sat(k):
    lat,lon,b,h=P[k]; n=512; la,lo=grid(lat,lon,b,h*1.0,n); need={}
    t=MG.toMGRS(lat,lon,MGRSPrecision=0); best=None
    m=re.match(r'(\d+)(\w)(\w\w)',t); base=f'sentinel-s2-l2a-cogs/{int(m[1])}/{m[2]}/{m[3]}'
    c=[]
    for ym in ('2024/4','2024/5','2023/4','2023/5','2024/3','2024/10'):
        x=U.urlopen(f'https://sentinel-cogs.s3.us-west-2.amazonaws.com/?list-type=2&prefix={base}/{ym}/&delimiter=/',timeout=30).read().decode(); c+=re.findall(r'<Prefix>([^<]+_L2A/)</Prefix>',x)
    if not c:
        b2=base.replace('/R/','/S/')
        for ym in ('2024/4','2024/5','2023/4'):
            x=U.urlopen(f'https://sentinel-cogs.s3.us-west-2.amazonaws.com/?list-type=2&prefix={b2}/{ym}/&delimiter=/',timeout=30).read().decode(); c+=re.findall(r'<Prefix>([^<]+_L2A/)</Prefix>',x)
    # cloud + coverage: check small decimated read
    out=None;bs=-1
    for p in c[:16]:
        try:
            with rasterio.open('/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/'+p+'TCI.tif') as d:
                xs,ys=transform('EPSG:4326',d.crs,lo.ravel().tolist(),la.ravel().tolist()); r,cc=rasterio.transform.rowcol(d.transform,xs,ys); r=np.array(r).reshape(n,n);cc=np.array(cc).reshape(n,n)
                r0,r1,c0,c1=r.min(),r.max()+1,cc.min(),cc.max()+1
                st=max(1,int((r1-r0)/900)); w=rasterio.windows.Window(c0,r0,c1-c0,r1-r0); A=d.read(window=w,boundless=True,fill_value=0,out_shape=(3,(r1-r0)//st,(c1-c0)//st))
                R=np.clip((r-r0)//st,0,A.shape[1]-1);C=np.clip((cc-c0)//st,0,A.shape[2]-1); I=np.moveaxis(A[:,R,C],0,2)
        except Exception as e: print(k,p,repr(e)[:90]);continue
        g=I.astype(float).mean(2); s=1-(g<3).mean()*3-(I.min(2)>250).mean()*2
        if s>bs: bs=s;out=I;best=p
        if s>.985: break
    Image.fromarray(out).save(f's_{k}.png'); return best.split('/')[-2],round(bs,3)
def one(k):
    try: H=dem(k); s=sat(k); return k,H.min().round(),H.max().round(),H[64,64].round(),s
    except Exception as e: return k,'ERR',repr(e)[:200]
with TP(6) as ex:
    for r in ex.map(one,sys.argv[1:] or P): print(*r,flush=True)
