const path = require('path');
const dedup = require('./jimeng-dedup');
const sheet = 'D:\\project\\python\\character-sheet\\downloads\\角色设定图\\2026-11-10_她真好看_角色设定图.png';
const video = 'D:\\project\\python\\character-sheet\\downloads\\xier也很悠闲\\2026-11-10_她真好看 #崩坏星穹铁道 #月升之前与兽共舞#卡芙卡 #绝区零_7706434489400003875\\2026-11-10_她真好看 #崩坏星穹铁道 #月升之前与兽共舞#卡芙卡 #绝区零_7706434489400003875.mp4';
dedup.generate({ sheetPath: sheet, videoPath: video, onLog: (m) => console.log(m) })
  .then((r) => { console.log(JSON.stringify({ dir: r.dir, files: r.files }, null, 2)); })
  .catch((e) => { console.error(e.stack || e); process.exit(1); });
