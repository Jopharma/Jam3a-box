import numpy as np,json,struct,os,io; from PIL import Image,ImageFilter; from pts import P
from scipy import ndimage as nd
H={'m':{},'t':[]};B=b''
def add(b):
    global B
    B+=b'\0'*(-len(B)%4); o=len(B); B+=b; return [o,len(b)]
for f in sorted(os.listdir('tx')): H['t'].append(add(open('tx/'+f,'rb').read()))
for k,(la,lo,b,h) in P.items():
    a=np.load(f'h_{k}.npy'); lo_,hi=float(a.min()),float(a.max()); q=np.uint16(np.round((a-lo_)/(hi-lo_)*65535)).tobytes()
    im=np.asarray(Image.open(f's_{k}.png').convert('RGB')).astype(float); bad=im.sum(2)<6
    if bad.mean()>.005:
        bad=nd.binary_dilation(bad,iterations=3); i=nd.distance_transform_edt(bad,return_distances=False,return_indices=True); m=im[i[0],i[1]]; m=nd.gaussian_filter(m,(6,6,0)); g=np.random.default_rng(1).normal(size=bad.shape)[...,None]*9; im=np.where(bad[...,None],m+nd.gaussian_filter(g,(1,1,0))*2,im)
    im=np.clip(im/255,0,1); l=im.mean(2,keepdims=True); im=np.clip(l+(im-l)*.92,0,1)*.93+.02
    o=io.BytesIO(); Image.fromarray(np.uint8(im*255)).save(o,'WEBP',quality=66,method=6)
    H['m'][k]=dict(h=add(q),s=add(o.getvalue()),lo=round(lo_,1),hi=round(hi,1),r=h)
j=json.dumps(H,separators=(',',':')).encode(); j+=b' '*(-len(j)%4)
open('/home/user/Jam3a-box/dfmaps.bin','wb').write(struct.pack('<I',len(j))+j+B); print(len(B)+len(j))
