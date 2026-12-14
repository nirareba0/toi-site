// 問いの下の横長の挿絵。小さい予告でも同じ絵を使う。動きと文字は入れない。
const ink = '#172941', snow = '#fffdf2', red = '#ff572f', blue = '#2361be', gold = '#ffba31';
const path = (fill, d) => `<path fill="${fill}" d="${d}"/>`;
const line = (color, width, d) => `<path fill="none" stroke="${color}" stroke-width="${width}" d="${d}"/>`;
const oval = (fill,x,y,rx,ry=rx) => `<ellipse fill="${fill}" cx="${x}" cy="${y}" rx="${rx}" ry="${ry}"/>`;
const group = (transform, body) => `<g transform="${transform}">${body}</g>`;
const repeat = (n, draw) => Array.from({length:n}, (_,i) => draw(i)).join('');
const birds = line(ink,2,'M0 10q6 -3 10 2q2 -7 9 -8M29 0q6 -1 8 4q3 -5 8 -5');
const clouds = path(snow,'M-8 49h138q-3 -4 -22 -5q-14 -14 -32 -7q-13 -20 -36 -8q-21 -2 -28 14zM271 66h137V34q-12 -3 -23 10q-21 -8 -35 9q-14 -4 -27 7z');
const shine = line(snow,2,'M0 8h16M8 0v16');
const ridge = path(snow,'M0 91L46 56 69 75 117 43 166 87 211 63 249 90 302 49 321 61 353 32 390 62V136H0Z')+
  path('#76c8ee','M0 104L46 56 33 80 56 69 42 93 117 43 95 75 117 64 111 85 149 72 166 87 211 63 204 92 247 92 302 49 289 75 353 32 335 68 361 50 355 73 390 62V135H0Z')+
  path('#3786cd','M0 92L50 79 10 105 83 88 130 98 176 95 218 86 268 99 311 75 293 96 390 73V137H0Z');

function penguin() {
  return oval('#ff7241',95,49,41)+clouds+ridge+group('translate(24 14)',birds)+
    path(blue,'M0 107H390V180H0Z')+line('#a0f5ff',1.6,'M0 113h48m-24 4h60m-17 -7h78m182 6h63m-31 -4h20M0 126h39m268 -4h43')+
    path('#7acdf4','M0 144L108 122 335 127 390 150V180H0Z')+
    path(snow,'M0 134L98 119 304 122 390 138 337 143 390 162V180H0V159L50 150 0 143Z')+
    oval('#8ad0ee',237,148,86,6)+oval('#8ad0ee',118,143,46,3)+
    // くちばし、翼、白い胸、足。横目で人間を見る。
    path('#f99521','M218 136q-30 6 -25 12l39 -1 4 -15m10 6q-18 7 -15 13h35l-6 -19')+
    path(ink,'M208 59C191 42 201 7 231 7C275 6 273 78 301 110L321 132 282 128Q271 149 224 141C180 135 188 84 208 59Z')+
    path(snow,'M222 50C199 48 204 20 225 23Q242 27 236 48C234 70 276 96 262 124Q253 144 219 137C181 126 199 84 222 50Z')+
    path(gold,'M218 39L177 49 181 43 209 34Z')+line(ink,1.7,'M177 49L216 38')+
    oval(ink,220,32,3.3)+oval(snow,219,31,1)+
    path(ink,'M245 63Q229 68 202 109Q199 121 222 111Q258 94 255 73Q254 63 245 63Z')+
    line('#41608b',2,'M258 68Q262 89 233 108M257 27l4 12')+
    path(gold,'M224 54Q230 52 233 46L234 60Q222 71 212 70Z')+
    // 赤い上着の人と足跡
    group('translate(109 68)',line(ink,7,'M7 46l-6 26h6M14 45l8 28h6')+
      path(ink,'M-4 24q-12 0 -12 23l11 3 7 -24')+
      path(red,'M-6 19q11 -7 19 0l10 29 -32 2Z')+line('#ae3828',2,'M1 28l5 11 12 -3')+
      line(red,7,'M5 26l12 6 14 -11')+oval(ink,33,19,4)+
      oval('#ffa960',7,10,9)+path(ink,'M-4 8Q-6 -1 5 -2Q13 -3 17 5L9 8 5 16 -2 15Z')+
      line(gold,4,'M-3 14l17 3M0 14Q-14 8 -25 13')+oval(ink,13,9,1))+
    line(ink,2,'M143 71l5 -6m4 12 9 -2m-10 10 6 3')+
    line('#5babdd',3,'M92 151l7 1m-29 4 7 -1m-33 11 10 -3m-33 10 8 -1M305 159l29 3m-198 -1 11 1M203 169l44 -3')+
    group('translate(302 15) scale(.8)',shine)+group('translate(164 17) scale(.6)',shine);
}

const palm = path(ink,'M-4 100Q5 48 0 0Q13 43 6 100ZM0 0Q-41 -23 -56 12L-27 3 -21 -4 -24 3ZM0 0Q-12 -40 -46 -26L-28 -19 -17 -21 -20 -16ZM0 0Q17 -43 48 -24L30 -17 21 -22 25 -15ZM0 0Q46 -18 53 25L22 7 15 0 16 6ZM0 0Q-38 -2 -32 39L-14 18 -13 10 -10 13ZM0 0Q24 -4 22 32L12 20 13 15Z');
function travel() {
  return oval('#ff703d',244,65,60)+clouds+group('translate(92 28)',birds)+
    path('#e09154','M0 120L68 66 140 103 203 110 297 57 390 115V180H0Z')+
    path('#ffc442','M34 134L155 22 301 132Z')+path('#ce5837','M155 22L301 132H195Z')+
    line('#ec9631',2,'M134 51h21m-40 26h16m18 33h25M92 98h20m-31 9h16m42 -49h6')+
    path('#ffdf7a','M0 119Q95 100 178 123Q281 147 390 95V180H0Z')+
    path('#f18744','M0 120Q127 166 253 130T390 125V180H0Z')+
    path('#ac4233','M0 138Q93 125 189 152T390 134V180H0Z')+
    group('translate(29 52) rotate(-7)',palm)+group('translate(342 38) rotate(9) scale(1.2)',palm)+
    group('translate(379 90) scale(.68)',palm)+
    path(ink,'M0 138Q101 170 166 162Q287 147 390 139V180H0Z')+
    group('translate(192 104)',line(ink,5,'M7 38l-8 19m9 -19 15 17')+
      path(ink,'M-5 19L11 9Q19 13 23 36L0 41Z')+oval(ink,5,7,7)+
      oval(snow,6,5,13,2)+path(snow,'M0 6L1 -2H10L12 6Z')+
      line(ink,3,'M9 19l16 5 5 -12M29 13l11 41')+path('#3193be','M-13 14Q-4 11 1 17L4 35 -10 38Z'))+
    line(snow,2,'M25 159h18m132 12h20m94 -11h16m-53 -23h18m-191 -12h30');
}

function time() {
  return oval('#ffeb86',191,94,86)+group('translate(0 8)',clouds)+
    group('translate(199 88) rotate(13)', oval(ink,0,0,76)+oval(snow,0,0,71)+
      repeat(60,i=>group('rotate('+i*6+')',line(ink,i%5?1:4,i%5?'M0 -67v3':'M0 -67v10')))+
      line(ink,6,'M-31 -16L0 0 23 -41')+line(red,3,'M-9 5L48 -24')+oval(red,0,0,6))+
    line(snow,3,'M19 16h109M90 25h28M278 35h120M259 43h78M0 77h103m-10 8h41')+
    path('#694782','M0 109L32 86 54 100 76 95 109 124H267L303 91 320 103 377 76 390 98V180H0Z')+
    path(ink,'M0 115H300Q333 115 370 150Q386 167 352 167H0Z')+
    path(snow,'M0 111H285Q314 110 340 128L358 144H0Z')+
    path(red,'M0 146H362L369 152H0Z')+
    repeat(10,i=>path(ink,'M'+(i*29)+' 120h21v17h-21Z'))+path(ink,'M294 120H320L344 138H301Z')+
    line('#ffab50',2,'M0 162h306M0 172h390M19 154l8 26m70 -26 8 26m70 -26 8 26m70 -26 8 26')+
    line(snow,2,'M0 124h118M32 131h47M0 149h153');
}

function tea() {
  return oval('#ff9075',205,93,81)+clouds+group('translate(35 30)',shine)+group('translate(318 90)',shine)+
    group('translate(191 85) rotate(-12)',path(ink,'M-56 -31H56L42 77H-42Z')+
      path(snow,'M-52 -30H52L38 73H-38Z')+path('#df925c','M-49 -14Q-20 -23 0 -14T49 -15L37 71H-37Z')+
      path(ink,'M7 60L24 -87H40L20 61Z')+path(red,'M10 60L27 -86H37L17 61Z')+
      repeat(14,i=>oval(ink,(i%5)*15-30+Math.sin(i)*4,62-15*Math.floor(i/5)+Math.sin(i*6)*5,7))+
      line(ink,11,'M-56 -32H56')+line(snow,5,'M-56 -32H56M-42 -15l5 34'))+
    group('translate(86 114) rotate(20)',path(ink,'M-54 -9H52L36 11H-32Z')+path(snow,'M0 -12L-35 -12 0 -64ZM5 -12H37L5 -51Z'))+
    group('translate(303 46) rotate(34)',path(ink,'M-19 -30H19V30H-19Z')+path(snow,'M-16 -27H16V27H-16Z')+path(blue,'M-16 -13H16V22H-16Z'))+
    repeat(7,i=>oval(ink,16+59*i,146+25*Math.cos(i*2),4+i));
}

function lake(night) {
  const light=night?'#ffde8e':snow;
  return oval(night?light:'#ff7743',255,56,night?32:48)+
    (night ? repeat(19,i=>oval(snow, (53*i)%390, 5+((13*i)%76),1.3)) : clouds+group('translate(66 27)',birds))+
    path(night?'#5a6ca9':'#ffad69','M0 92L68 54 151 97 205 78 266 95 334 60 390 99V180H0Z')+
    path(night?'#283c74':'#967191','M0 70Q72 119 184 114T390 62V180H0Z')+
    path(night?'#465697':'#ffb57c','M0 115H390V180H0Z')+
    repeat(13,i=>oval(light,254+8*Math.sin(i*15),117+5*i,13+Math.cos(i)*8,1.4))+
    path(ink,'M0 89L39 103 58 94 88 118 106 111 136 126H0ZM390 78L352 103 335 98 322 111 314 107 285 125H390Z')+
    group('translate(185 139)',oval(ink,0,0,19,8)+oval(ink,-12,-10,7)+path(ink,'M-25 -9L-14 -12V-8ZM8 1L24 -5 14 4Z'))+
    line(light,2,'M132 146h33m32 -7h23m-41 14h28m-86 10h24m168 -21h38m-291 -8h36');
}
const scenes = {
  penguin:['#a0e4ff',penguin], travel:['#ffda88',travel], time:['#ff9987',time],
  tea:['#a8e2cd',tea], lake:['#ffe4bf',()=>lake(false)], night:['#364477',()=>lake(true)],
  peak:['#bcdefa',()=>oval('#ff9849',280,50,36)+clouds+ridge+group('translate(95 24)',birds)+path(ink,'M0 90Q195 175 390 81V180H0Z')]
};
export function landscape(scene, small=false) {
  const [sky, draw] = scenes[scene] || scenes.lake;
  return `<svg class="landscape" aria-hidden="true" viewBox="0 0 390 180" preserveAspectRatio="xMidYMid slice" stroke-linejoin="round" stroke-linecap="round">
    <rect width="390" height="180" fill="${sky}"/>${draw()}
    ${small ? '' : `<filter id="paper-grain"><feTurbulence type="fractalNoise" baseFrequency=".54" numOctaves="3" stitchTiles="stitch"/></filter>
    <rect width="390" height="180" filter="url(#paper-grain)" opacity=".19" style="mix-blend-mode:multiply"/>`}
  </svg>`;
}
export const skyColor = scene => scenes[scene]?.[0] || scenes.lake[0];

