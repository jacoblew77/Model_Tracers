/**
 * Model Tracers — Interactive Canvas UI, Synoptic Contours, Shaded Fields & Parcel Controls
 */
(function () {
  'use strict';

  var Engine = window.TracerEngine;
  var tBoot = Date.now();
  var statusBox = document.getElementById('statusBox');
  var logBox = document.getElementById('logBox');
  var timeReadout = document.getElementById('timeReadout');

  function log(msg, cls) {
    var dt = ((Date.now() - tBoot) / 1000).toFixed(2);
    var div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = '[+' + dt + 's] ' + msg;
    logBox.appendChild(div);
    logBox.scrollTop = logBox.scrollHeight;
  }

  window.addEventListener('error', function (e) {
    log('Error: ' + e.message, 'log-err');
    logBox.classList.add('open');
  });

  document.getElementById('toggleLogsBtn').onclick = function () {
    logBox.classList.toggle('open');
  };

  // --- 1. MAP PROJECTION & FALLBACK GEOGRAPHY ---
  var canvas = document.getElementById('mapCanvas');
  var ctx = canvas.getContext('2d');
  var view = { lat: 38.0, lon: -102.0, scale: 20 };

  var mapData = {
    land: [],
    lakes: [],
    rivers: [],
    coast: [[-90, 90, -180, 180, [70,-165, 71,-156, 69,-130, 58,-136, 49,-125, 40,-124, 34,-120, 23,-110, 31,-114, 20,-105, 18,-94, 26,-97, 30,-89, 25,-80, 35,-75, 41,-70, 45,-66, 49,-67, 52,-56, 60,-65]]],
    borders: [[-90, 90, -180, 180, [49,-123, 49,-95, 48,-89, 46,-84, 43,-79, 45,-75, 47,-68]], [-90, 90, -180, 180, [32.5,-117, 31.3,-111, 31.8,-106.5, 29.5,-104.3, 29.8,-101.4, 26,-97.2]]],
    states: []
  };

  var CITIES = [
    { n: 'Flagstaff', lat: 35.20, lon: -111.65, minS: 14 }, { n: 'Phoenix', lat: 33.45, lon: -112.07, minS: 9 },
    { n: 'Tucson', lat: 32.22, lon: -110.97, minS: 18 }, { n: 'Las Vegas', lat: 36.17, lon: -115.14, minS: 14 },
    { n: 'Salt Lake City', lat: 40.76, lon: -111.89, minS: 10 }, { n: 'Albuquerque', lat: 35.08, lon: -106.65, minS: 13 },
    { n: 'El Paso', lat: 31.76, lon: -106.49, minS: 18 }, { n: 'Denver', lat: 39.74, lon: -104.99, minS: 7 },
    { n: 'Boise', lat: 43.62, lon: -116.20, minS: 14 }, { n: 'Billings', lat: 45.78, lon: -108.50, minS: 15 },
    { n: 'Seattle', lat: 47.61, lon: -122.33, minS: 7 }, { n: 'Portland', lat: 45.52, lon: -122.68, minS: 14 },
    { n: 'San Francisco', lat: 37.77, lon: -122.42, minS: 8 }, { n: 'Los Angeles', lat: 34.05, lon: -118.24, minS: 7 },
    { n: 'San Diego', lat: 32.72, lon: -117.16, minS: 18 }, { n: 'Rapid City', lat: 44.08, lon: -103.23, minS: 16 },
    { n: 'Omaha', lat: 41.26, lon: -95.93, minS: 14 }, { n: 'Kansas City', lat: 39.10, lon: -94.58, minS: 11 },
    { n: 'Oklahoma City', lat: 35.47, lon: -97.52, minS: 13 }, { n: 'Amarillo', lat: 35.22, lon: -101.83, minS: 18 },
    { n: 'Dallas', lat: 32.78, lon: -96.80, minS: 7 }, { n: 'Houston', lat: 29.76, lon: -95.37, minS: 12 },
    { n: 'Minneapolis', lat: 44.98, lon: -93.27, minS: 9 }, { n: 'Chicago', lat: 41.88, lon: -87.63, minS: 6 },
    { n: 'St. Louis', lat: 38.63, lon: -90.20, minS: 13 }, { n: 'New Orleans', lat: 29.95, lon: -90.07, minS: 13 },
    { n: 'Atlanta', lat: 33.75, lon: -84.39, minS: 8 }, { n: 'Miami', lat: 25.76, lon: -80.19, minS: 8 },
    { n: 'Nashville', lat: 36.16, lon: -86.78, minS: 15 }, { n: 'Detroit', lat: 42.33, lon: -83.05, minS: 14 },
    { n: 'Washington', lat: 38.91, lon: -77.04, minS: 10 }, { n: 'New York', lat: 40.71, lon: -74.01, minS: 6 },
    { n: 'Boston', lat: 42.36, lon: -71.06, minS: 13 }, { n: 'Toronto', lat: 43.65, lon: -79.38, minS: 11 },
    { n: 'Calgary', lat: 51.05, lon: -114.07, minS: 12 }, { n: 'Vancouver', lat: 49.28, lon: -123.12, minS: 14 },
    { n: 'Winnipeg', lat: 49.90, lon: -97.14, minS: 13 }, { n: 'Mexico City', lat: 19.43, lon: -99.13, minS: 9 },
    { n: 'London', lat: 51.51, lon: -0.13, minS: 7 }, { n: 'Tokyo', lat: 35.68, lon: 139.65, minS: 7 }
  ];

  function getCosCenter() {
    return Math.max(0.2, Math.cos(view.lat * Math.PI / 180));
  }

  function project(lat, lon) {
    var cosC = getCosCenter();
    return [
      canvas.width * 0.5 + (lon - view.lon) * view.scale * cosC,
      canvas.height * 0.5 - (lat - view.lat) * view.scale
    ];
  }

  function unproject(x, y) {
    var cosC = getCosCenter();
    return {
      lat: Math.max(-85, Math.min(85, view.lat - (y - canvas.height * 0.5) / view.scale)),
      lon: view.lon + (x - canvas.width * 0.5) / (view.scale * cosC)
    };
  }

  function getViewBounds() {
    var tl = unproject(0, 0);
    var br = unproject(canvas.width, canvas.height);
    return { minLat: br.lat - 2, maxLat: tl.lat + 2, minLon: tl.lon - 3, maxLon: br.lon + 3 };
  }

  // --- 2. COLORMAPS & SHADED FORECAST RASTER ---
  var useFahrenheit = true;
  var activeShadedField = 'td';
  var showHeightContours = true;
  var showMslpContours = false;
  var showWindBarbs = true;
  var showPaths = true;

  var offCanvas = document.createElement('canvas');
  offCanvas.width = 128;
  offCanvas.height = 128;
  var offCtx = offCanvas.getContext('2d');
  var cachedRasterKey = '';

  function sampleStops(val, stops) {
    if (val <= stops[0][0]) return stops[0];
    var last = stops[stops.length - 1];
    if (val >= last[0]) return last;
    for (var i = 0; i < stops.length - 1; i++) {
      var a = stops[i], b = stops[i + 1];
      if (val >= a[0] && val <= b[0]) {
        var f = (val - a[0]) / (b[0] - a[0]);
        return [
          val,
          (a[1] + f * (b[1] - a[1])) | 0,
          (a[2] + f * (b[2] - a[2])) | 0,
          (a[3] + f * (b[3] - a[3])) | 0,
          (a[4] + f * (b[4] - a[4])) | 0
        ];
      }
    }
    return last;
  }

  var COLOR_RAMPS = {
    td: {
      label: 'Dewpoint', minC: -20, maxC: 25,
      stops: [
        [-25, 92, 64, 51, 140], [-10, 150, 113, 72, 155], [0, 196, 178, 86, 165],
        [7, 132, 204, 102, 180], [13, 34, 197, 94, 195], [18, 13, 148, 136, 210],
        [22, 56, 189, 248, 220], [26, 168, 85, 247, 230]
      ]
    },
    temp: {
      label: 'Temperature', minC: -35, maxC: 38,
      stops: [
        [-40, 147, 51, 234, 195], [-20, 59, 130, 246, 190], [0, 34, 211, 238, 185],
        [10, 74, 222, 128, 185], [20, 250, 204, 21, 190], [30, 249, 115, 22, 205],
        [40, 220, 38, 38, 220]
      ]
    },
    rh: {
      label: 'Relative Humidity', minC: 10, maxC: 100, unit: '%',
      stops: [
        [10, 120, 83, 55, 110], [35, 100, 116, 139, 95], [60, 74, 222, 128, 155],
        [80, 16, 185, 129, 200], [95, 6, 182, 212, 225]
      ]
    },
    wspd: {
      label: 'Wind Speed', minC: 5, maxC: 65, unit: 'kt',
      stops: [
        [5, 30, 58, 138, 40], [12, 56, 189, 248, 150], [22, 74, 222, 128, 175],
        [32, 250, 204, 21, 195], [45, 249, 115, 22, 215], [60, 236, 72, 153, 230],
        [75, 255, 255, 255, 240]
      ]
    },
    prcp: {
      label: 'Precip Rate (1h)', minC: 0, maxC: 10, unit: 'mm/h',
      stops: [
        [0.0, 0, 0, 0, 0], [0.1, 74, 222, 128, 150], [1.0, 22, 163, 74, 190],
        [3.0, 250, 204, 21, 210], [6.0, 249, 115, 22, 225], [12.0, 220, 38, 38, 240]
      ]
    }
  };

  function cToDisplay(c) { return useFahrenheit ? (c * 9 / 5 + 32) : c; }

  // --- 3. APPLICATION STATE & TRAJECTORY COORDINATION ---
  var windField = null;
  var currentTIdx = 168;
  var anchorTIdx = 168;
  var playTimer = null;

  var centerSeed = { lat: 38.0, lon: -102.0 };
  var seedOffsets = [];
  var trajectories = [];

  function initDefaultOffsets(spacing) {
    seedOffsets = [];
    for (var r = -1; r <= 1; r++) {
      for (var c = -1; c <= 1; c++) {
        seedOffsets.push({ dLat: r * spacing, dLon: c * spacing });
      }
    }
  }
  initDefaultOffsets(1.8);

  function recomputeAllTrajectories() {
    if (!windField) return;
    trajectories = seedOffsets.map(function (off) {
      return Engine.computeSingleTrajectory(
        windField,
        centerSeed.lat + off.dLat,
        centerSeed.lon + off.dLon,
        anchorTIdx
      );
    });
  }

  function reSquareAtCurrentTime(useAdvectedCentroid) {
    if (!windField) return;
    var targetLat = view.lat, targetLon = view.lon;

    if (useAdvectedCentroid && trajectories.length === 9) {
      var sumLat = 0, sumLon = 0;
      for (var i = 0; i < trajectories.length; i++) {
        sumLat += trajectories[i][currentTIdx].lat;
        sumLon += trajectories[i][currentTIdx].lon;
      }
      targetLat = sumLat / trajectories.length;
      targetLon = sumLon / trajectories.length;
    }

    var pad = windField.dLat * 0.7;
    centerSeed.lat = Math.max(windField.minLat + pad, Math.min(windField.maxLat - pad, targetLat));
    centerSeed.lon = Math.max(windField.minLon + pad, Math.min(windField.maxLon - pad, targetLon));
    anchorTIdx = currentTIdx;

    initDefaultOffsets(Math.max(0.8, windField.dLat * 0.52));
    recomputeAllTrajectories();
    updateTimelineUI(currentTIdx);
    log('Re-anchored 3×3 square at tIdx=' + anchorTIdx + ' (' + centerSeed.lat.toFixed(1) + '°, ' + centerSeed.lon.toFixed(1) + '°)', 'log-ok');
  }

  function renderColorbar() {
    var wrap = document.getElementById('colorbarWrap');
    if (!activeShadedField) {
      wrap.classList.remove('open');
      return;
    }
    wrap.classList.add('open');
    var cfg = COLOR_RAMPS[activeShadedField];
    var cbC = document.getElementById('cbCanvas');
    var cbCtx = cbC.getContext('2d');
    var img = cbCtx.createImageData(cbC.width, cbC.height);

    for (var x = 0; x < cbC.width; x++) {
      var val = cfg.minC + (x / (cbC.width - 1)) * (cfg.maxC - cfg.minC);
      var rgba = sampleStops(val, cfg.stops);
      for (var y = 0; y < cbC.height; y++) {
        var p = (y * cbC.width + x) * 4;
        img.data[p] = rgba[1];
        img.data[p + 1] = rgba[2];
        img.data[p + 2] = rgba[3];
        img.data[p + 3] = Math.max(150, rgba[4]);
      }
    }
    cbCtx.putImageData(img, 0, 0);

    var lvlTag = windField ? (activeShadedField === 'prcp' ? 'Surface' :
      (windField.level === '10m' && (activeShadedField === 'td' || activeShadedField === 'temp' || activeShadedField === 'rh') ? '2m' : windField.level)) : '';
    document.getElementById('cbLabel').textContent = cfg.label + (lvlTag ? ' (' + lvlTag + ')' : '');
    document.getElementById('cbUnit').textContent = cfg.unit || (useFahrenheit ? '°F' : '°C');

    var ticksEl = document.getElementById('cbTicks');
    ticksEl.innerHTML = '';
    for (var k = 0; k <= 4; k++) {
      var vRaw = cfg.minC + (k / 4) * (cfg.maxC - cfg.minC);
      var vDisp = vRaw;
      if (activeShadedField === 'td' || activeShadedField === 'temp') vDisp = cToDisplay(vRaw);
      else if (activeShadedField === 'wspd') vDisp = vRaw * 1.94384;
      var sp = document.createElement('span');
      sp.textContent = activeShadedField === 'prcp' ? vDisp.toFixed(1) : Math.round(vDisp);
      ticksEl.appendChild(sp);
    }
  }

  // --- 4. MARCHING-SQUARES CONTOURS & WIND BARB RENDERERS ---
  var MS_EDGES = [
    [], [[3,0]], [[0,1]], [[3,1]], [[1,2]], [[3,2],[0,1]], [[0,2]], [[3,2]],
    [[2,3]], [[0,2]], [[0,3],[1,2]], [[1,2]], [[2,1]], [[0,1]], [[3,0]], []
  ];

  function drawContours(upsampled, interval, styleOpts) {
    var wf = windField;
    var M = upsampled.M, grid = upsampled.grid;
    var subLat = (wf.maxLat - wf.minLat) / (M - 1);
    var subLon = (wf.maxLon - wf.minLon) / (M - 1);

    var firstLvl = Math.ceil(upsampled.minV / interval) * interval;
    var placedLabels = [];

    for (var lvl = firstLvl; lvl <= upsampled.maxV; lvl += interval) {
      var isMajor = (Math.round(lvl / interval) % 2 === 0);
      var isHighlight = (styleOpts.highlightVal !== undefined && Math.abs(lvl - styleOpts.highlightVal) < 0.01);

      ctx.save();
      ctx.strokeStyle = isHighlight ? '#38bdf8' : styleOpts.color;
      ctx.lineWidth = isHighlight ? 2.3 : (isMajor ? styleOpts.majorWidth : styleOpts.minorWidth);
      if (styleOpts.dashed && !isHighlight) ctx.setLineDash([5, 4]);

      ctx.beginPath();
      var candidateMid = null;
      var segCount = 0;

      for (var r = 0; r < M - 1; r++) {
        var lat0 = wf.minLat + r * subLat, lat1 = lat0 + subLat;
        for (var c = 0; c < M - 1; c++) {
          var v00 = grid[r][c], v10 = grid[r][c + 1];
          var v11 = grid[r + 1][c + 1], v01 = grid[r + 1][c];

          var code = (v00 >= lvl ? 1 : 0) | (v10 >= lvl ? 2 : 0) | (v11 >= lvl ? 4 : 0) | (v01 >= lvl ? 8 : 0);
          if (code === 0 || code === 15) continue;

          var lon0 = wf.minLon + c * subLon, lon1 = lon0 + subLon;

          function edgePt(edgeId) {
            var f;
            if (edgeId === 0) { f = (lvl - v00) / ((v10 - v00) || 1e-6); return project(lat0, lon0 + f * subLon); }
            if (edgeId === 1) { f = (lvl - v10) / ((v11 - v10) || 1e-6); return project(lat0 + f * subLat, lon1); }
            if (edgeId === 2) { f = (lvl - v01) / ((v11 - v01) || 1e-6); return project(lat1, lon0 + f * subLon); }
            f = (lvl - v00) / ((v01 - v00) || 1e-6); return project(lat0 + f * subLat, lon0);
          }

          var pairs = MS_EDGES[code];
          for (var p = 0; p < pairs.length; p++) {
            var a = edgePt(pairs[p][0]);
            var b = edgePt(pairs[p][1]);
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
            segCount++;

            if (!candidateMid && r > 3 && r < M - 4 && c > 3 && c < M - 4 && segCount > 5) {
              var mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]);
              var clear = true;
              for (var q = 0; q < placedLabels.length; q++) {
                if (Math.hypot(mx - placedLabels[q][0], my - placedLabels[q][1]) < 85) { clear = false; break; }
              }
              if (clear) candidateMid = [mx, my];
            }
          }
        }
      }
      ctx.stroke();
      ctx.restore();

      if (candidateMid) {
        placedLabels.push(candidateMid);
        var txt = String(Math.round(lvl));
        ctx.save();
        ctx.font = 'bold 10px sans-serif';
        var tw = ctx.measureText(txt).width + 6;
        ctx.fillStyle = 'rgba(11, 18, 33, 0.85)';
        ctx.fillRect(candidateMid[0] - tw * 0.5, candidateMid[1] - 6.5, tw, 13);
        ctx.fillStyle = isHighlight ? '#38bdf8' : styleOpts.labelColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, candidateMid[0], candidateMid[1]);
        ctx.restore();
      }
    }
  }

  function drawWindBarb(x, y, uMs, vMs, lat) {
    var spdKt = Math.hypot(uMs, vMs) * 1.94384;
    if (spdKt < 2.5) {
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    var len = 21;
    var mag = Math.hypot(uMs, vMs);
    var ux = -uMs / mag;
    var uy = vMs / mag;

    var hemi = lat >= 0 ? 1 : -1;
    var px = -uy * hemi;
    var py = ux * hemi;

    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + ux * len, y + uy * len);
    ctx.stroke();

    var rem = Math.round(spdKt / 5) * 5;
    var pos = len;
    var barbLen = 7.5;

    while (rem >= 50) {
      var b1x = x + ux * pos, b1y = y + uy * pos;
      var b2x = x + ux * (pos - 4.5), b2y = y + uy * (pos - 4.5);
      ctx.beginPath();
      ctx.moveTo(b1x, b1y);
      ctx.lineTo(b1x + px * barbLen + ux * 1.5, b1y + py * barbLen + uy * 1.5);
      ctx.lineTo(b2x, b2y);
      ctx.closePath();
      ctx.fill();
      rem -= 50;
      pos -= 5.5;
    }

    while (rem >= 10) {
      var fx = x + ux * pos, fy = y + uy * pos;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + px * barbLen + ux * 2.2, fy + py * barbLen + uy * 2.2);
      ctx.stroke();
      rem -= 10;
      pos -= 3.6;
    }

    if (rem >= 5) {
      var hPos = (spdKt < 10) ? (len - 3.5) : pos;
      var hx = x + ux * hPos, hy = y + uy * hPos;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx + px * (barbLen * 0.55) + ux * 1.2, hy + py * (barbLen * 0.55) + uy * 1.2);
      ctx.stroke();
    }
  }

  // --- 5. MAIN CANVAS COMPOSITOR ---
  function drawCulledFeatures(features, vb, isPoly, fillColor, strokeColor, lineWidth) {
    if (!features || !features.length) return;
    if (fillColor) ctx.fillStyle = fillColor;
    if (strokeColor) { ctx.strokeStyle = strokeColor; ctx.lineWidth = lineWidth; }

    ctx.beginPath();
    for (var i = 0; i < features.length; i++) {
      var f = features[i];
      if (f[1] < vb.minLat || f[0] > vb.maxLat || f[3] < vb.minLon || f[2] > vb.maxLon) continue;
      var pts = f[4];
      for (var k = 0; k < pts.length; k += 2) {
        var p = project(pts[k], pts[k + 1]);
        if (k === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
      if (isPoly) ctx.closePath();
    }
    if (fillColor) ctx.fill();
    if (strokeColor) ctx.stroke();
  }

  function updateShadedOffscreen() {
    if (!windField || !activeShadedField) return;
    var key = windField.modelId + '_' + windField.level + '_' + windField.minLat + '_' + windField.minLon + '_' + currentTIdx + '_' + activeShadedField;
    if (cachedRasterKey === key) return;
    cachedRasterKey = key;

    var wf = windField;
    var W = offCanvas.width, H = offCanvas.height;
    var img = offCtx.createImageData(W, H);
    var ramp = COLOR_RAMPS[activeShadedField].stops;

    for (var py = 0; py < H; py++) {
      var lat = wf.maxLat - (py / (H - 1)) * (wf.maxLat - wf.minLat);
      for (var px = 0; px < W; px++) {
        var lon = wf.minLon + (px / (W - 1)) * (wf.maxLon - wf.minLon);
        var val = 0;
        if (activeShadedField === 'td') val = Engine.bilerpField(wf, wf.td, lat, lon, currentTIdx);
        else if (activeShadedField === 'temp') val = Engine.bilerpField(wf, wf.temp, lat, lon, currentTIdx);
        else if (activeShadedField === 'rh') val = Engine.bilerpField(wf, wf.rh, lat, lon, currentTIdx);
        else if (activeShadedField === 'prcp') val = Engine.bilerpField(wf, wf.prcp, lat, lon, currentTIdx);
        else if (activeShadedField === 'wspd') {
          var w = Engine.getWindAt(wf, lat, lon, currentTIdx);
          val = w ? Math.hypot(w.u, w.v) : 0;
        }

        var rgba = sampleStops(val || 0, ramp);
        var idx = (py * W + px) * 4;
        img.data[idx] = rgba[1];
        img.data[idx + 1] = rgba[2];
        img.data[idx + 2] = rgba[3];
        img.data[idx + 3] = rgba[4];
      }
    }
    offCtx.putImageData(img, 0, 0);
  }

  function drawAll() {
    var W = canvas.width, H = canvas.height;
    var vb = getViewBounds();

    ctx.fillStyle = '#06101e';
    ctx.fillRect(0, 0, W, H);

    // 1. Land & Lakes
    drawCulledFeatures(mapData.land, vb, true, '#111d30', null, 0);
    drawCulledFeatures(mapData.lakes, vb, true, '#06101e', '#1e3a5f', 0.7);

    // 2. Graticule
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.lineWidth = 0.8;
    ctx.fillStyle = '#475569';
    ctx.font = '10px sans-serif';
    for (var lat = -80; lat <= 80; lat += 10) {
      var py = project(lat, view.lon)[1];
      if (py >= 0 && py <= H) {
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
        ctx.fillText(lat + '°', W - 32, py - 3);
      }
    }
    for (var lon = -180; lon <= 180; lon += 10) {
      var px = project(view.lat, lon)[0];
      if (px >= 0 && px <= W) {
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
        ctx.fillText(lon + '°', px + 3, 13);
      }
    }

    // 3. Shaded Forecast Parameter (under crisp vector borders)
    if (windField && activeShadedField) {
      updateShadedOffscreen();
      var pNW = project(windField.maxLat, windField.minLon);
      var pSE = project(windField.minLat, windField.maxLon);
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.62;
      ctx.drawImage(offCanvas, pNW[0], pNW[1], pSE[0] - pNW[0], pSE[1] - pNW[1]);
      ctx.restore();
    }

    // 4. Vector Rivers, State Borders, International Borders & Coastlines
    drawCulledFeatures(mapData.rivers, vb, false, null, 'rgba(30, 64, 110, 0.55)', 0.8);
    drawCulledFeatures(mapData.states, vb, false, null, 'rgba(148, 163, 184, 0.38)', 0.9);
    drawCulledFeatures(mapData.borders, vb, false, null, 'rgba(203, 213, 225, 0.62)', 1.3);
    drawCulledFeatures(mapData.coast, vb, false, null, 'rgba(226, 232, 240, 0.72)', 1.35);

    // 5. Reference Cities
    ctx.font = '10px sans-serif';
    for (var c = 0; c < CITIES.length; c++) {
      var city = CITIES[c];
      if (view.scale < city.minS) continue;
      if (city.lat < vb.minLat || city.lat > vb.maxLat || city.lon < vb.minLon || city.lon > vb.maxLon) continue;
      var cp = project(city.lat, city.lon);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(cp[0] - 1.5, cp[1] - 1.5, 3, 3);
      ctx.fillStyle = 'rgba(226, 232, 240, 0.82)';
      ctx.fillText(city.n, cp[0] + 5, cp[1] + 3);
    }

    if (!windField) return;

    // 6. Domain Bounding Box
    var dNW = project(windField.maxLat, windField.minLon);
    var dSE = project(windField.minLat, windField.maxLon);
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.3;
    ctx.strokeRect(dNW[0], dNW[1], dSE[0] - dNW[0], dSE[1] - dNW[1]);
    ctx.restore();

    // 7. MSLP Isobars + High / Low Extrema
    if (showMslpContours) {
      var mslpGrid = Engine.buildUpsampledGrid(windField, windField.mslp, currentTIdx, 4);
      drawContours(mslpGrid, 4, {
        color: 'rgba(253, 224, 71, 0.78)',
        labelColor: '#fde047',
        majorWidth: 1.5,
        minorWidth: 1.0,
        dashed: true
      });
      var r2d = mslpGrid.raw2D, N = windField.gridN;
      for (var ri = 1; ri < N - 1; ri++) {
        for (var ci = 1; ci < N - 1; ci++) {
          var vCenter = r2d[ri][ci];
          var isMax = true, isMin = true;
          for (var dr = -1; dr <= 1; dr++) {
            for (var dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              if (r2d[ri + dr][ci + dc] >= vCenter) isMax = false;
              if (r2d[ri + dr][ci + dc] <= vCenter) isMin = false;
            }
          }
          if ((isMax && vCenter >= 1016) || (isMin && vCenter <= 1008)) {
            var ep = project(windField.minLat + ri * windField.dLat, windField.minLon + ci * windField.dLon);
            ctx.save();
            ctx.font = 'bold 16px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillStyle = isMax ? '#60a5fa' : '#f87171';
            ctx.fillText(isMax ? 'H' : 'L', ep[0], ep[1]);
            ctx.font = 'bold 10px sans-serif';
            ctx.fillText(Math.round(vCenter), ep[0], ep[1] + 12);
            ctx.restore();
          }
        }
      }
    }

    // 8. Geopotential Height Isohypses (dam)
    if (showHeightContours) {
      var ghGrid = Engine.buildUpsampledGrid(windField, windField.gh, currentTIdx, 4);
      var ghLvl = windField.ghLevel;
      var zInt = (ghLvl === '250hPa') ? 12 : (ghLvl === '500hPa' ? 6 : 3);
      drawContours(ghGrid, zInt, {
        color: 'rgba(226, 232, 240, 0.88)',
        labelColor: '#f8fafc',
        majorWidth: 1.8,
        minorWidth: 1.15,
        dashed: false,
        highlightVal: ghLvl === '500hPa' ? 540 : undefined
      });
    }

    // 9. Wind Barbs
    if (showWindBarbs) {
      ctx.save();
      ctx.strokeStyle = 'rgba(203, 213, 225, 0.65)';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.65)';
      ctx.lineWidth = 1.15;
      var bStep = windField.dLat * 0.75;
      for (var bLat = windField.minLat + bStep * 0.4; bLat <= windField.maxLat - 0.1; bLat += bStep) {
        for (var bLon = windField.minLon + bStep * 0.4; bLon <= windField.maxLon - 0.1; bLon += bStep) {
          var bw = Engine.getWindAt(windField, bLat, bLon, currentTIdx);
          if (!bw) continue;
          var bp = project(bLat, bLon);
          drawWindBarb(bp[0], bp[1], bw.u, bw.v, bLat);
        }
      }
      ctx.restore();
    }

    if (!trajectories.length) return;

    // 10. Forward & Backward Trajectory Paths
    if (showPaths) {
      for (var i = 0; i < trajectories.length; i++) {
        var tr = trajectories[i];

        ctx.save();
        ctx.strokeStyle = 'rgba(192, 132, 252, 0.82)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (var tb = anchorTIdx; tb >= 0; tb--) {
          var pb = project(tr[tb].lat, tr[tb].lon);
          if (tb === anchorTIdx) ctx.moveTo(pb[0], pb[1]);
          else ctx.lineTo(pb[0], pb[1]);
          if (tr[tb].clipped) break;
        }
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = 'rgba(251, 146, 60, 0.90)';
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        for (var tf = anchorTIdx; tf < tr.length; tf++) {
          var pf = project(tr[tf].lat, tr[tf].lon);
          if (tf === anchorTIdx) ctx.moveTo(pf[0], pf[1]);
          else ctx.lineTo(pf[0], pf[1]);
          if (tr[tf].clipped) break;
        }
        ctx.stroke();
      }
    }

    // 11. Active Deforming Green Fluid Polygon
    var ring = [0, 1, 2, 5, 8, 7, 6, 3];
    ctx.save();
    ctx.fillStyle = 'rgba(34, 197, 94, 0.20)';
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    for (var rIdx = 0; rIdx < ring.length; rIdx++) {
      var rPt = trajectories[ring[rIdx]][currentTIdx];
      var rp = project(rPt.lat, rPt.lon);
      if (rIdx === 0) ctx.moveTo(rp[0], rp[1]);
      else ctx.lineTo(rp[0], rp[1]);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 12. Draggable Seed Nodes & Center Handle
    var atSeedTime = (currentTIdx === anchorTIdx);
    ctx.save();
    ctx.globalAlpha = atSeedTime ? 1.0 : 0.45;
    for (var s = 0; s < seedOffsets.length; s++) {
      var sp = project(centerSeed.lat + seedOffsets[s].dLat, centerSeed.lon + seedOffsets[s].dLon);
      ctx.beginPath();
      ctx.arc(sp[0], sp[1], 4.8, 0, Math.PI * 2);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#0284c7';
      ctx.stroke();
    }
    var cpH = project(centerSeed.lat, centerSeed.lon);
    ctx.beginPath();
    ctx.arc(cpH[0], cpH[1], 8.5, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    // 13. Active Parcel Positions
    for (var a = 0; a < trajectories.length; a++) {
      var apt = trajectories[a][currentTIdx];
      var ap = project(apt.lat, apt.lon);
      ctx.beginPath();
      ctx.arc(ap[0], ap[1], 5, 0, Math.PI * 2);
      ctx.fillStyle = apt.clipped ? '#ef4444' : '#22c55e';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  // --- 6. INTERACTION & POINT WEATHER INSPECTOR ---
  var dragState = null;
  var inspCoords = document.getElementById('inspCoords');
  var inspData = document.getElementById('inspData');

  function updateInspector(lat, lon) {
    inspCoords.textContent = 'Lat: ' + lat.toFixed(2) + '°, Lon: ' + lon.toFixed(2) + '°';
    if (!windField) return;
    var w = Engine.getWindAt(windField, lat, lon, currentTIdx);
    if (!w) {
      inspData.innerHTML = '<span class="insp-muted">Outside fetched model domain</span>';
      return;
    }
    var zDam = Engine.bilerpField(windField, windField.gh, lat, lon, currentTIdx);
    var mslp = Engine.bilerpField(windField, windField.mslp, lat, lon, currentTIdx);
    var tC = Engine.bilerpField(windField, windField.temp, lat, lon, currentTIdx);
    var tdC = Engine.bilerpField(windField, windField.td, lat, lon, currentTIdx);
    var rhVal = Engine.bilerpField(windField, windField.rh, lat, lon, currentTIdx);
    var prcp = Engine.bilerpField(windField, windField.prcp, lat, lon, currentTIdx);

    var spdKt = Math.hypot(w.u, w.v) * 1.94384;
    var dirDeg = (Math.atan2(-w.u, -w.v) * 180 / Math.PI + 360) % 360;
    var uSym = useFahrenheit ? '°F' : '°C';

    inspData.innerHTML =
      '<b>' + windField.ghLevel + ' Z:</b> ' + zDam.toFixed(1) + ' dam &nbsp;|&nbsp; <b>MSLP:</b> ' + mslp.toFixed(1) + ' hPa<br>' +
      '<b>T / Td:</b> ' + cToDisplay(tC).toFixed(1) + uSym + ' / ' + cToDisplay(tdC).toFixed(1) + uSym +
      ' (' + Math.round(rhVal) + '% RH)<br>' +
      '<b>Wind:</b> ' + Math.round(dirDeg) + '° @ ' + Math.round(spdKt) + ' kt' +
      (prcp >= 0.05 ? ' &nbsp;|&nbsp; <b>Pcp:</b> ' + prcp.toFixed(1) + ' mm/h' : '');
  }

  canvas.addEventListener('mousedown', function (e) {
    var mx = e.clientX, my = e.clientY;
    if (windField) {
      var ch = project(centerSeed.lat, centerSeed.lon);
      if (Math.hypot(mx - ch[0], my - ch[1]) <= 13) {
        dragState = { mode: 'center' };
        return;
      }
      for (var i = 0; i < seedOffsets.length; i++) {
        var sp = project(centerSeed.lat + seedOffsets[i].dLat, centerSeed.lon + seedOffsets[i].dLon);
        if (Math.hypot(mx - sp[0], my - sp[1]) <= 10) {
          dragState = { mode: 'seed', seedIdx: i };
          return;
        }
      }
    }
    dragState = { mode: 'pan', startX: mx, startY: my, startLat: view.lat, startLon: view.lon };
  });

  window.addEventListener('mousemove', function (e) {
    var ll = unproject(e.clientX, e.clientY);
    updateInspector(ll.lat, ll.lon);

    if (!dragState) return;
    if (dragState.mode === 'pan') {
      var cosC = Math.max(0.2, Math.cos(dragState.startLat * Math.PI / 180));
      view.lon = dragState.startLon - (e.clientX - dragState.startX) / (view.scale * cosC);
      view.lat = Math.max(-75, Math.min(75, dragState.startLat + (e.clientY - dragState.startY) / view.scale));
      drawAll();
    } else if (dragState.mode === 'center') {
      centerSeed.lat = ll.lat;
      centerSeed.lon = ll.lon;
      recomputeAllTrajectories();
      drawAll();
    } else if (dragState.mode === 'seed') {
      seedOffsets[dragState.seedIdx].dLat = ll.lat - centerSeed.lat;
      seedOffsets[dragState.seedIdx].dLon = ll.lon - centerSeed.lon;
      recomputeAllTrajectories();
      drawAll();
    }
  });

  window.addEventListener('mouseup', function () { dragState = null; });

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    view.scale = Math.max(4, Math.min(130, view.scale * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
    drawAll();
  }, { passive: false });

  document.getElementById('zoomInBtn').onclick = function () { view.scale = Math.min(130, view.scale * 1.3); drawAll(); };
  document.getElementById('zoomOutBtn').onclick = function () { view.scale = Math.max(4, view.scale / 1.3); drawAll(); };

  function resizeCanvas() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    drawAll();
  }
  window.addEventListener('resize', resizeCanvas);

  // --- 7. UI CONTROLS & DATA ORCHESTRATION ---
  var fetchBtn = document.getElementById('fetchBtn');
  var modelSelect = document.getElementById('modelSelect');
  var levelSelect = document.getElementById('levelSelect');
  var domainSize = document.getElementById('domainSize');
  var timeSlider = document.getElementById('timeSlider');
  var playBtn = document.getElementById('playBtn');
  var nowBtn = document.getElementById('nowBtn');
  var seedTimeBtn = document.getElementById('seedTimeBtn');
  var reSquareBtn = document.getElementById('reSquareBtn');
  var reSquareTimelineBtn = document.getElementById('reSquareTimelineBtn');
  var centerSquareBtn = document.getElementById('centerSquareBtn');

  function fmtSigned(hrs) { return (hrs >= 0 ? '+' : '') + hrs + 'h'; }

  function updateTimelineUI(tIdx) {
    currentTIdx = tIdx;
    if (!windField) return;
    var maxIdx = windField.times.length - 1;
    var dt = new Date(windField.times[tIdx] * 1000);
    timeReadout.textContent = dt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

    document.getElementById('nowBadge').textContent = 'From Now: ' + fmtSigned(tIdx - windField.nowIdx);
    document.getElementById('seedBadge').textContent = 'Parcel Δt: ' + fmtSigned(tIdx - anchorTIdx);

    document.getElementById('nowTick').style.left = ((windField.nowIdx / maxIdx) * 100).toFixed(1) + '%';
    document.getElementById('seedTick').style.left = ((anchorTIdx / maxIdx) * 100).toFixed(1) + '%';

    drawAll();
  }

  var shadedBtns = document.querySelectorAll('#shadedChips .chip');
  shadedBtns.forEach(function (btn) {
    btn.onclick = function () {
      var fld = btn.getAttribute('data-field');
      if (activeShadedField === fld) {
        activeShadedField = null;
        btn.classList.remove('active');
      } else {
        activeShadedField = fld;
        shadedBtns.forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
      }
      cachedRasterKey = '';
      renderColorbar();
      drawAll();
    };
  });

  document.getElementById('unitBtn').onclick = function (e) {
    useFahrenheit = !useFahrenheit;
    e.target.textContent = useFahrenheit ? '°F' : '°C';
    renderColorbar();
  };

  function bindLayerToggle(id, getter, setter) {
    var el = document.getElementById(id);
    el.onclick = function () {
      var next = !getter();
      setter(next);
      el.classList.toggle('layer-on', next);
      drawAll();
    };
  }
  bindLayerToggle('btnHeight', function () { return showHeightContours; }, function (v) { showHeightContours = v; });
  bindLayerToggle('btnMslp', function () { return showMslpContours; }, function (v) { showMslpContours = v; });
  bindLayerToggle('btnBarbs', function () { return showWindBarbs; }, function (v) { showWindBarbs = v; });
  bindLayerToggle('btnPaths', function () { return showPaths; }, function (v) { showPaths = v; });

  reSquareBtn.onclick = function () { reSquareAtCurrentTime(true); };
  reSquareTimelineBtn.onclick = function () { reSquareAtCurrentTime(true); };
  centerSquareBtn.onclick = function () { reSquareAtCurrentTime(false); };

  nowBtn.onclick = function () {
    if (!windField) return;
    timeSlider.value = windField.nowIdx;
    updateTimelineUI(windField.nowIdx);
  };
  seedTimeBtn.onclick = function () {
    if (!windField) return;
    timeSlider.value = anchorTIdx;
    updateTimelineUI(anchorTIdx);
  };
  timeSlider.oninput = function (e) { updateTimelineUI(parseInt(e.target.value, 10)); };

  playBtn.onclick = function () {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
      playBtn.textContent = '▶ Play';
    } else {
      playBtn.textContent = '⏸ Pause';
      playTimer = setInterval(function () {
        var nxt = parseInt(timeSlider.value, 10) + 1;
        if (nxt > parseInt(timeSlider.max, 10)) nxt = 0;
        timeSlider.value = nxt;
        updateTimelineUI(nxt);
      }, 75);
    }
  };

  async function loadModel(keepExistingAnchor) {
    var modelId = modelSelect.value;
    var level = levelSelect.value;
    var span = parseFloat(domainSize.value);
    var reqLat = keepExistingAnchor && windField ? centerSeed.lat : view.lat;
    var reqLon = keepExistingAnchor && windField ? centerSeed.lon : view.lon;

    fetchBtn.disabled = true;
    timeReadout.textContent = 'Fetching ' + modelId.toUpperCase() + ' (' + level + ')...';
    statusBox.innerHTML = 'Requesting <b>' + modelId.toUpperCase() + ' ' + level + '</b> winds, heights, MSLP &amp; moisture...';

    try {
      var d = await Engine.fetchModelDomain({
        modelId: modelId,
        centerLat: reqLat,
        centerLon: reqLon,
        span: span,
        gridN: 9,
        level: level
      }, log);

      windField = d;
      cachedRasterKey = '';

      if (!keepExistingAnchor) {
        centerSeed = { lat: reqLat, lon: reqLon };
        anchorTIdx = d.nowIdx;
        currentTIdx = d.nowIdx;
        initDefaultOffsets(Math.max(0.8, d.dLat * 0.52));
      } else {
        anchorTIdx = Math.min(d.times.length - 1, anchorTIdx);
        currentTIdx = Math.min(d.times.length - 1, currentTIdx);
      }

      timeSlider.max = d.times.length - 1;
      timeSlider.value = currentTIdx;
      timeSlider.disabled = false;
      playBtn.disabled = false;
      nowBtn.disabled = false;
      seedTimeBtn.disabled = false;
      reSquareBtn.disabled = false;
      reSquareTimelineBtn.disabled = false;
      centerSquareBtn.disabled = false;

      renderColorbar();
      recomputeAllTrajectories();
      updateTimelineUI(currentTIdx);

      log(d.modelName + ' ' + level + ' loaded (' + d.times.length + ' hrs).', 'log-ok');
      statusBox.innerHTML = 'Loaded <b>' + d.modelName + ' ' + level + '</b>. Scrub to any hour and click <b>⬛ Re-Square at t</b> to re-anchor!';
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      log('Fetch error: ' + msg, 'log-err');
      logBox.classList.add('open');
      statusBox.innerHTML = '<span style="color:#f87171;">Fetch Error: ' + msg + '</span>';
      timeReadout.textContent = 'Load Failed — Check Logs';
    } finally {
      fetchBtn.disabled = false;
    }
  }

  fetchBtn.onclick = function () { loadModel(false); };
  levelSelect.onchange = function () { loadModel(true); };
  modelSelect.onchange = function () { loadModel(true); };

  // Boot sequence
  resizeCanvas();
  renderColorbar();
  Engine.loadNaturalEarthBasemap(log).then(function (compiled) {
    if (compiled && compiled.coast && compiled.coast.length) {
      mapData = compiled;
      drawAll();
    }
  });
  loadModel(false);
})();
