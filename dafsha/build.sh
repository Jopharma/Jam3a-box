#!/bin/sh
# بيجمّع dafsha/src بملف واحد dfmaps.js
cd "$(dirname "$0")/.." || exit 1
v=$(md5sum dfmaps.bin | cut -c1-8)
{ echo '/* خرائط دفشة: أماكن حقيقية من الأردن. المصدر بمجلد dafsha/src */'; echo "window.DFMAPS=(()=>{const VER='$v',BASE=(document.currentScript?.src||'').replace(/[^/]*\$/,'');"; cat dafsha/src/1-core.js dafsha/src/2-parts.js dafsha/src/3-maps.js dafsha/src/4-world.js; echo '})();'; } > dfmaps.js
node --check dfmaps.js || exit 1
j=$(md5sum dfmaps.js | cut -c1-8); sed -i "s/dfmaps\.js?v=[0-9a-z]*/dfmaps.js?v=$j/" index.html
wc -c dfmaps.js
