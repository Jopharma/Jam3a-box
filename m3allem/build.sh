#!/bin/sh
# يجمع ملفات src بملف واحد: m3allem.js جنب index.html
cd "$(dirname "$0")" || exit 1
{ echo '/* معلّم | M3ALLEM - OXA GAMES. ملف مبني من m3allem/src، لا تعدّل هون */'; echo '(()=>{"use strict";'; echo "const M3V={p:'$(md5sum ../m3people.bin | cut -c1-8)',l:'$(md5sum ../m3place.bin | cut -c1-8)'};"; for f in src/1-data.js src/2-sim.js src/3-kit.js src/3b-people.js src/3c-place.js src/3d-post.js src/3e-photos.js src/3f-jo.js src/4-props.js src/4a-more.js src/4b-decor.js src/4c-cars.js src/5a-life.js src/5b-town.js src/5-world.js src/6-ui.js src/7-game.js src/8-net.js; do [ -f "$f" ] && sed '/^if(typeof module/d' "$f"; echo; done; echo 'window.M3={open:c=>M3G.boot(c),close:()=>M3G.quit(),_:{M3G,M3S,M3D,M3N,M3A}};})();'; } > ../m3allem.js
node --check ../m3allem.js && wc -c ../m3allem.js
# رقم النسخة بالرابط عشان المتصفح ما يضل على ملف قديم
V=$(md5sum ../m3allem.js | cut -c1-8)
[ -f ../index.html ] && sed -i "s/m3allem\.js?v=[0-9a-z]*/m3allem.js?v=$V/" ../index.html
