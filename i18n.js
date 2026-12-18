// Chinese / English switch.
//  - Text written in the HTML is swapped by exact match against STATIC_EN (the Chinese original is kept on the node).
//  - Text built by the scripts uses L('中文', 'English').
//  - Place names: the 12 air stations and 12 districts have English names; MRT stations, parks, markets and roads
//    keep their Chinese names (the data has no official English names for them).
// The choice is remembered on this device only (localStorage 'runner-air-lang').
let LANG = 'zh';
try { if (localStorage.getItem('runner-air-lang') === 'en') LANG = 'en'; } catch (e) {}
const L = (zh, en) => LANG === 'en' ? en : zh;

const PLACE_EN = {
  // air-quality stations (Taipei Department of Environmental Protection)
  '大安站': 'Daan Stn.', '大直站': 'Dazhi Stn.', '中正站': 'Zhongzheng Stn.', '內湖站': 'Neihu Stn.', '木柵站': 'Muzha Stn.',
  '信義站': 'Xinyi Stn.', '南港站': 'Nangang Stn.', '天母站': 'Tianmu Stn.', '延平站': 'Yanping Stn.', '向陽站': 'Xiangyang Stn.',
  '承德站': 'Chengde Stn.', '中北站': 'Zhongbei Stn.',
  // districts
  '中正區': 'Zhongzheng Dist.', '大同區': 'Datong Dist.', '中山區': 'Zhongshan Dist.', '松山區': 'Songshan Dist.', '大安區': 'Daan Dist.',
  '萬華區': 'Wanhua Dist.', '信義區': 'Xinyi Dist.', '士林區': 'Shilin Dist.', '北投區': 'Beitou Dist.', '內湖區': 'Neihu Dist.',
  '南港區': 'Nangang Dist.', '文山區': 'Wenshan Dist.',
  // names the page itself uses
  '大安森林公園': 'Daan Forest Park', '12 站平均': '12-station mean', '我的路線': 'My route', '我的位置': 'My location',
  '地圖上的位置': 'Point on the map', '地圖上的點': 'Point on the map', '一般測站': 'General station', '交通測站': 'Traffic station'
};
const PN = n => LANG === 'en' && n ? (PLACE_EN[n] || n) : n;

const STATIC_EN = {
  '跑前空品地圖': 'Pre-Run Air Map',
  // home
  '研究故事': 'Story', '資料限制': 'Limitations', '進入地圖': 'Open the map',
  '臺北・跑者・空氣品質': 'TAIPEI · RUNNERS · AIR QUALITY',
  '跑步之前，': 'Before you run,', '先看一眼空氣。': 'check the air.',
  '跑步時每分鐘吸入的空氣是靜止時的好幾倍。我們把臺北 12 個空品測站一整年（2025/11–2026/10）的逐時資料，和跑者常去的公園、河濱、人行道與樹蔭放在同一張地圖上，讓你挑一個空氣比較乾淨的時段與路線出門。':
    'You breathe several times more air per minute when running than at rest. We put a full year (Nov 2025 – Oct 2026) of hourly data from Taipei’s 12 air-quality stations on one map, together with the parks, riversides, sidewalks and tree shade runners use, so you can pick a cleaner hour and route.',
  '時間軸分色：找出你這裡空氣較好的時段': 'Colour-coded time bar: find the cleaner hours where you are',
  '自動規劃路線：避開車多、人潮與夜市': 'Automatic routes that avoid heavy traffic, crowds and night markets',
  '人行道、樹蔭、車流，一張地圖看完': 'Sidewalks, tree shade and traffic on one map',
  '大安森林公園外圈路線': 'Daan Forest Park outer loop',
  '往下看資料 ↓': 'See the data ↓',
  '為什麼跑者要在意': 'Why runners should care',
  '路跑本身不會造成肺癌，但空氣品質是戶外跑者值得在意的環境因素。本專題不推論跑步與肺癌之間的因果關係。':
    'Running does not cause lung cancer, but air quality is an environmental factor outdoor runners should care about. This project makes no causal claim about running and lung cancer.',
  '約 8': '≈ 8', '倍': '×',
  '中等強度運動時，每分鐘通氣量約為靜止時的 8 倍（8.1 → 62.8 L/min）。': 'During moderate exercise, air breathed per minute is about 8 times the resting rate (8.1 → 62.8 L/min).',
  '第 1': 'Group 1', '級': '',
  '戶外空氣污染與懸浮微粒被列為第一級致癌物。': 'Outdoor air pollution and particulate matter are classified as Group 1 carcinogens.',
  '清晨': 'Dawn', '與': '&', '傍晚': 'dusk',
  '國人跑步時段主要集中在清晨與傍晚至夜間，剛好和上下班車潮重疊。': 'In Taiwan most people run at dawn or from dusk into the night — the same hours as rush-hour traffic.',
  '運動部《114 年運動現況調查報告》': 'Ministry of Sports, 2025 Sports Participation Survey',
  '我們用了哪些資料': 'The data we used',
  '全部是公開資料，來源、時間與限制都寫在 README。': 'All open data; sources, dates and limitations are listed in the README.',
  '站': 'stations',
  '臺北市環保局空品監測站，含 3 個設在路口的交通測站。': 'Air-quality stations of the Taipei Department of Environmental Protection, including 3 roadside traffic stations.',
  '逐時觀測資料': 'Hourly observations',
  '資料告訴我們的事': 'What the data shows',
  '以下數字都是網頁載入時，直接由資料算出來的。': 'Every number below is calculated from the data when the page loads.',
  '平日 NO₂（和車流相關）12 站平均，24 小時｜粉色帶＝上下班尖峰｜滑鼠移到圖上看每小時數值': 'Weekday NO₂ (traffic-related), 12-station mean over 24 hours | pink bands = rush hours | point at the chart for each hour',
  '平日 NO2 24 小時變化': 'Weekday NO2 over 24 hours',
  '結論與限制': 'Conclusions and limitations',
  '同一條路線，換個時段，車流相關的污染可以差到一倍以上。地圖能幫你比較「時段」；但要比較兩條路線，這份資料還不夠細。':
    'On the same route, traffic-related pollution can more than double depending on the hour. The map helps you compare hours; to compare two routes, this data is not detailed enough.',
  '只有 12 個測站：路線與公園的數值是「最近測站」的值，全區面是依距離推估，都不是現場實測。':
    'Only 12 stations: values for routes and parks come from the nearest station, and the city-wide surface is estimated by distance. None of it is measured on site.',
  '數值是 2025/11–2026/10 一年的逐時平均（也可分季節看），代表「通常」的情況，不是即時預報；國定假日沒有另外排除。':
    'Values are hourly means over one year (Nov 2025 – Oct 2026, also by season): typical conditions, not a live forecast; public holidays are not removed.',
  '這些都是暴露的替代指標，不能用來證明對肺部健康的影響。': 'These are proxy indicators of exposure and cannot prove effects on lung health.',
  '挑一個時段，跑一條你的路線': 'Pick an hour, run your route',
  '拖動時間軸、在地圖上點選起點與終點，或匯入 GPX。': 'Drag the time bar, pick a start and a finish on the map, or import a GPX file.',
  '首頁攝影照片由專題作者提供。': 'Home page photos provided by the project author.',
  // poster home page
  '跑步之前，先看一眼空氣。': 'Before you run, check the air.', '臺北 12 個空品測站・一整年逐時資料・跑者路線地圖': '12 Taipei air stations · a year of hourly data · a map for runners',
  // home page, round 32
  '為什麼跑者要在意空氣品質': 'Why runners should care about air quality',
  '跑步時，呼吸量約為平常的': 'When running, you breathe about ', '8 倍': '8 times as much air',
  '中等強度運動時，每分鐘通氣量從 8.1 升到 62.8 L/min。': 'At moderate effort, air breathed per minute rises from 8.1 to 62.8 L/min.',
  '戶外空氣污染與懸浮微粒被列為': 'Outdoor air pollution and particulate matter are ', '第一級致癌物': 'Group 1 carcinogens',
  '國際癌症研究機構（IARC）的分類。': 'Classified by the International Agency for Research on Cancer (IARC).',
  '國人跑步時段主要集中在': 'In Taiwan, most people run ', '清晨與傍晚至夜間': 'at dawn and from dusk into the night',
  '剛好和上下班車潮重疊。': 'The same hours as rush-hour traffic.',
  '暴露在交通等來源的 NO₂，會': 'Exposure to NO₂ from traffic and other sources can ', '據研究，暴露在交通等來源的 NO₂，將會': 'Research shows that exposure to NO₂ from traffic and other sources ',  '加重呼吸道疾病': 'worsens respiratory disease',
  '不同時間跑，真的有差嗎？': 'Does the hour you run really matter?',
  '資料限制': 'Data limitations',
  '只有 12 個測站，路線上的數值依距離推估，不是現場實測。': 'Only 12 stations: values along a route are estimated by distance, not measured on site.',
  '數值是一年的逐時平均，不是即時預報。': 'Values are hourly means over one year, not a live forecast.',
  '這些是暴露的替代指標，不能證明對健康的影響。': 'These are proxies for exposure and cannot prove effects on health.',
  '往下看': 'Scroll', '今天怎麼跑': 'How to run today', '出門前，先挑一個時段。': 'Before you head out, pick an hour.', '出門挑一個時段。': 'Pick your hour to head out.', '空氣較好': 'cleaner air', '空氣較差': 'dirtier air',
  '大安森林公園・外圈一圈': 'Daan Forest Park · one outer loop', '同一條路，早一點出門差多少？': 'Same route — what does going earlier change?', '跑者空氣品質地圖': 'Runner Air Quality Map',
  // map: top bar, floating controls, time bar
  '回到首頁（研究故事）': 'Back to the home page', '圖層與時段': 'Layers & time', '路線規劃': 'Route planner',
  '顯示上方工具列': 'Show the toolbar', '平日': 'Weekday', '假日': 'Weekend',
  '淡色面＝推估，非實測': 'Pale surface = estimate, not measured',
  '收合時間軸': 'Collapse the time bar', '展開時間軸': 'Expand the time bar',
  '24 小時分色，點一格跳到該小時': '24 hourly cells; click one to jump to that hour',
  '播放 24 小時': 'Play 24 hours', '播放': 'Play', '小時': 'Hour',
  '清晨 05': 'Dawn 05', '早尖峰 08': 'AM rush 08', '午間 12': 'Noon 12', '晚尖峰 18': 'PM rush 18', '夜跑 21': 'Night 21', '深夜 03': 'Late 03',
  '圖例': 'Legend', '展開圖層與時段': 'Open layers & time', '圖層 ›': 'Layers ›', '展開路線規劃': 'Open the route planner', '‹ 路線': '‹ Route',
  // left card
  '收合': 'Collapse', '圖層': 'Layers', '空氣品質': 'Air quality', '全區推估面': 'City-wide estimate',
  '淡色，由 12 站推估，非實測': 'Pale; estimated from 12 stations, not measured',
  '跑步環境': 'Running environment', '人行道': 'Sidewalks', '樹蔭': 'Tree shade', '公園綠地': 'Parks & green space',
  '商圈市集': 'Markets & night markets', '也顯示未營業的夜市（空心）': 'Also show closed night markets (hollow)', '工廠': 'Factories',
  '交通與人流': 'Traffic & crowds', '車流（道路上色）': 'Traffic (coloured roads)', '人流（捷運站光暈）': 'Crowds (MRT station halos)',
  '起訖流向（動畫）': 'Origin–destination flows (animated)', '暫停動畫': 'Pause animation', '繼續動畫': 'Resume animation', '圖層說明': 'About the layers',
  '商圈市集＝夜市／攤販集中場（依營業時間亮起）＋傳統市場（無營業時間，固定顯示）。工廠是「登記工廠」，不等於污染源。人行道：深灰＝步道型（實體），淺灰＝標線型（地面標線劃設）；縮小時以細線表示分布，放大到街道層級顯示實際範圍。樹蔭：縮小時以綠色濃淡表示樹木密度，放大後顯示每一棵樹（深綠＝行道樹、淺綠＝公園樹木）；樹多不等於一定有遮蔭。':
    'Markets = night markets / vendor zones (lit during opening hours) + traditional markets (no opening hours, always shown). Factories are registered factories, not pollution sources. Sidewalks: dark grey = built sidewalks, light grey = painted on the road; zoomed out they show as thin lines, zoom in to street level to see their real extent. Tree shade: zoomed out, the green intensity shows tree density; zoomed in, every tree is shown (dark green = street trees, light green = park trees). More trees does not guarantee shade.',
  '依空品等級找時段與地點': 'Find hours and places by AQI level', '24 小時變化': '24-hour profile', '24 小時折線圖': '24-hour line chart',
  '點曲線可跳到該小時。灰色虛線＝12 站平均。': 'Click the curve to jump to that hour. Grey dashed line = 12-station mean.',
  '資料來源與檢核': 'Sources and checks',
  // time bar (AQI bar chart)
  '全年': 'Year', '冬': 'Winter', '春': 'Spring', '夏': 'Summer', '秋': 'Autumn', '官方標準': 'Official', '相對比較': 'Relative',
  '找適合跑步的時段': 'Find a good time to run', '時段': 'Hours', '開始': 'START', '出發': 'Go', '規劃路線 ›': 'Plan a route ›', '污染物': 'Pollutant', '平日或假日': 'Weekday or weekend', '24 小時空氣品質長條圖，點一根跳到該小時': '24-hour air-quality bars; click one to jump to that hour',
  // right card
  '起點・我的位置': 'Start · my location', '尚未設定': 'Not set', '地圖點選': 'Pick on map', '選擇行政區': 'Choose a district',
  '行政區': 'District', '清除': 'Clear', '終點・想跑到哪裡': 'Finish · where to?', '捷運站、公園、路名…': 'MRT station, park, road…',
  '搜尋終點': 'Search for a finish', '我比較在意': 'I care about', '規劃路線': 'Plan route', '清除終點': 'Clear finish',
  '位置只在這台裝置上計算，不會上傳。': 'Your location is processed on this device only and never uploaded.',
  '我的路線（自己畫／匯入 GPX）': 'My route (draw / import GPX)', '畫路線': 'Draw route', '匯入 GPX': 'Import GPX', '復原': 'Undo',
  '匯入時隱藏起終點 200 m': 'Hide the first and last 200 m on import', '什麼時候跑比較好': 'When is it better to run?',
  '展開或收合面板': 'Expand or collapse the panel',
  '重播開場動畫': 'Replay the opening flight', '重看新手教學': 'Replay the tour', '略過動畫 ›': 'Skip ›'
};

// swap every text node / attribute found in STATIC_EN; the Chinese original stays on the node so it can come back
const I18N_ATTRS = ['title', 'aria-label', 'placeholder'];
function translateStatic(root = document.body) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n =>
    n.parentElement && /^(SCRIPT|STYLE)$/.test(n.parentElement.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  for (let n; (n = w.nextNode());) {
    if (n.__zh === undefined) { const k = n.nodeValue.trim(); if (!(k in STATIC_EN)) continue; n.__zh = n.nodeValue; }
    const k = n.__zh.trim();
    n.nodeValue = LANG === 'en' ? n.__zh.replace(k, STATIC_EN[k]) : n.__zh;
  }
  for (const el of root.querySelectorAll(I18N_ATTRS.map(a => `[${a}]`).join(','))) for (const a of I18N_ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const key = `__zh_${a}`;
    if (el[key] === undefined) { if (!(el.getAttribute(a) in STATIC_EN)) continue; el[key] = el.getAttribute(a); }
    el.setAttribute(a, LANG === 'en' ? STATIC_EN[el[key]] : el[key]);
  }
  document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-Hant';
  document.title = L('GTAIR｜跑者空氣品質地圖', 'GTAIR | Runner Air Quality Map');
  for (const b of document.querySelectorAll('.langSw button')) b.setAttribute('aria-pressed', b.dataset.lang === LANG);
}

// language switch: re-render everything that is built by the scripts (registered by the page)
const LANG_HOOKS = [];
function setLang(l) {
  if (l === LANG) return;
  LANG = l;
  try { localStorage.setItem('runner-air-lang', l); } catch (e) {}
  for (const f of LANG_HOOKS) { try { f(); } catch (e) { console.error(e); } }
  translateStatic();
}
