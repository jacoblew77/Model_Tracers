/**
 * Model Tracers — Web Mercator Map Engine, Domain-Clipped Marching Squares,
 * 3D Convective Trajectory Controls & Interactive Two-Track Parcel Meteogram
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

  // --- 1. TRUE WEB MERCATOR PROJECTION (EPSG:3857) ---
  var canvas = document.getElementById('mapCanvas');
  var ctx = canvas.getContext('2d');
  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  var view = { lat: 34.0, lon: -100.0, scale: 9.5 };

  function mercY(lat) {
    var clamped = Math.max(-84, Math.min(84, lat));
    return RAD2DEG * Math.log(Math.tan(Math.PI * 0.25 + (clamped * DEG2RAD) * 0.5));
  }

  function invMercY(ym) {
    return (2 * Math.atan(Math.exp(ym * DEG2RAD)) - Math.PI * 0.5) * RAD2DEG;
  }

  function project(lat, lon) {
    return [
      canvas.width * 0.5 + (lon - view.lon) * view.scale,
      canvas.height * 0.5 - (mercY(lat) - mercY(view.lat)) * view.scale
    ];
  }

  function unproject(x, y) {
    var ymCenter = mercY(view.lat);
    var ym = ymCenter - (y - canvas.height * 0.5) / view.scale;
    return {
      lat: Math.max(-84, Math.min(84, invMercY(ym))),
      lon: view.lon + (x - canvas.width * 0.5) / view.scale
    };
  }

  function getViewBounds() {
    var tl = unproject(0, 0);
    var br = unproject(canvas.width, canvas.height);
    return { minLat: br.lat - 2, maxLat: tl.lat + 2, minLon: tl.lon - 3, maxLon: br.lon + 3 };
  }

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
    { n: 'Dallas', lat: 32.78, lon: -96.80, minS: 7 }, { n: 'Houston', lat: 29.76, lon: -95.37, minS: 11 },
    { n: 'Minneapolis', lat: 44.98, lon: -93.27, minS: 8 }, { n: 'Chicago', lat: 41.88, lon: -87.63, minS: 6 },
    { n: 'St. Louis', lat: 38.63, lon: -90.20, minS: 13 }, { n: 'New Orleans', lat: 29.95, lon: -90.07, minS: 11 },
    { n: 'Atlanta', lat: 33.75, lon: -84.39, minS: 8 }, { n: 'Miami', lat: 25.76, lon: -80.19, minS: 7 },
    { n: 'Nashville', lat: 36.16, lon: -86.78, minS: 15 }, { n: 'Detroit', lat: 42.33, lon: -83.05, minS: 14 },
    { n: 'Washington', lat: 38.91, lon: -77.04, minS: 10 }, { n: 'New York', lat: 40.71, lon: -74.01, minS: 6 },
    { n: 'Boston', lat: 42.36, lon: -71.06, minS: 12 }, { n: 'Toronto', lat: 43.65, lon: -79.38, minS: 10 },
    { n: 'Calgary', lat: 51.05, lon: -114.07, minS: 10 }, { n: 'Vancouver', lat: 49.28, lon: -123.12, minS: 11 },
    { n: 'Winnipeg', lat: 49.90, lon: -97.14, minS: 11 }, { n: 'Halifax', lat: 44.65, lon: -63.57, minS: 10 },
    { n: 'Anchorage', lat: 61.22, lon: -149.90, minS: 7 }, { n: 'Honolulu', lat: 21.31, lon: -157.86, minS: 6 },
    { n: 'Mexico City', lat: 19.43, lon: -99.13, minS: 7 }, { n: 'Havana', lat: 23.11, lon: -82.37, minS: 9 },
    { n: 'San Juan', lat: 18.47, lon: -66.11, minS: 8 }, { n: 'Panama City', lat: 8.98, lon: -79.52, minS: 8 },
    { n: 'Bogotá', lat: 4.71, lon: -74.07, minS: 8 }, { n: 'Bermuda', lat: 32.30, lon: -64.78, minS: 9 }
  ];

  // --- 2. METEOROLOGICAL COLOR SCALES ---
  var useFahrenheit = true;
  var activeShadedField = 'td';
  var showHeightContours = true;
  var showMslpContours = false;
  var showWindBarbs = true;
  var showPaths = false;

  var enableVertical3D = true;
  var enableConvection = false;
  var meteogramOpen = true;
  var meteoHalfWindowHrs = 36; // default ±72h total span (36h each side) -> synced with active button below
  var meteoSpanHrs = 72;       // ±72h button = 72h each side (144h window) or ±hrs; here data-hrs="72" = ±72h
  var meteoCenterMode = 'seed';
  var meteoTrack2Mode = 'thermo';
  var meteoHoverTIdx = null;

  var RASTER_W = 768;
  var RASTER_H = 576;
  var offCanvas = document.createElement('canvas');
  offCanvas.width = RASTER_W;
  offCanvas.height = RASTER_H;
  var offCtx = offCanvas.getContext('2d');
  var offImgData = offCtx.createImageData(RASTER_W, RASTER_H);
  var rasterBufA = new Float32Array(RASTER_W * RASTER_H);
  var rasterBufB = new Float32Array(RASTER_W * RASTER_H);
  var rasterRowLats = new Float32Array(RASTER_H);
  var cachedRasterKey = '';
  var cachedVisBounds = null;

  function sampleStops(val, stops) {
    if (val <= stops[0][0]) return stops[0];
    var last = stops[stops.length - 1];
    if (val >= last[0]) return last;
    for (var i = 0; i < stops.length - 1; i++) {
      var a = stops[i], b = stops[i + 1];
      if (val >= a[0] && val <= b[0]) {
        var f = (val - a[0]) / ((b[0] - a[0]) || 1e-6);
        return [
          val,
          Math.round(a[1] + f * (b[1] - a[1])),
          Math.round(a[2] + f * (b[2] - a[2])),
          Math.round(a[3] + f * (b[3] - a[3])),
          Math.round(a[4] + f * (b[4] - a[4]))
        ];
      }
    }
    return last;
  }

  var PRCP_ANCHORS = [0.1, 0.5, 1.25, 4, 11, 22, 40, 65];

  function prcpToNorm(mmHr) {
    if (mmHr < 0.1) return -1;
    var nSeg = PRCP_ANCHORS.length - 1;
    if (mmHr >= PRCP_ANCHORS[nSeg]) return 1.0;
    for (var i = 0; i < nSeg; i++) {
      var a = PRCP_ANCHORS[i], b = PRCP_ANCHORS[i + 1];
      if (mmHr >= a && mmHr <= b) {
        var f = Math.log(mmHr / a) / Math.log(b / a);
        return (i + f) / nSeg;
      }
    }
    return 1.0;
  }

  function normToPrcp(u) {
    var nSeg = PRCP_ANCHORS.length - 1;
    var scaled = Math.max(0, Math.min(nSeg - 1e-6, u * nSeg));
    var i = Math.floor(scaled);
    var f = scaled - i;
    var a = PRCP_ANCHORS[i], b = PRCP_ANCHORS[i + 1];
    return a * Math.pow(b / a, f);
  }

  var COLOR_RAMPS = {
    td: {
      label: 'Dewpoint', minVal: -22, maxVal: 27, isTemp: true, monotonic: false,
      stops: [
        [-25, 82, 54, 36, 150],   [-16, 124, 85, 56, 162],  [-8, 168, 134, 92, 170],
        [0, 182, 198, 124, 180],  [6, 116, 204, 110, 196],  [11, 34, 184, 94, 210],
        [15, 132, 212, 56, 222],  [18, 245, 208, 32, 232],  [20.5, 249, 132, 24, 238],
        [22.5, 232, 46, 36, 244], [24.5, 180, 18, 38, 248], [27.0, 118, 12, 54, 252]
      ]
    },
    pwat: {
      label: 'Precipitable Water', minVal: 4, maxVal: 72, unit: 'mm', clampMin: 0, monotonic: true,
      ticksRaw: [4, 20, 36, 54, 72],
      stops: [
        [0, 15, 23, 42, 0],       [6, 108, 84, 58, 95],     [14, 72, 138, 168, 155],
        [22, 20, 184, 154, 192],  [30, 52, 208, 92, 212],   [38, 190, 226, 44, 224],
        [46, 250, 184, 20, 234],  [54, 242, 84, 28, 242],   [62, 198, 24, 58, 248],
        [72, 168, 56, 212, 252]
      ]
    },
    temp: {
      label: 'Temperature', minVal: -36, maxVal: 42, isTemp: true, monotonic: false,
      stops: [
        [-40, 245, 208, 254, 232], [-30, 168, 85, 247, 228], [-20, 88, 66, 227, 224],
        [-10, 29, 104, 228, 220],  [-2, 14, 165, 233, 218],  [0, 56, 229, 245, 224],
        [6, 45, 212, 162, 216],    [12, 86, 208, 88, 216],   [18, 192, 224, 48, 220],
        [23, 250, 196, 20, 226],   [28, 249, 118, 22, 232],  [33, 226, 42, 38, 240],
        [38, 152, 18, 36, 246],    [43, 244, 144, 198, 250]
      ]
    },
    rh: {
      label: 'Relative Humidity', minVal: 10, maxVal: 100, unit: '%', clampMin: 0, clampMax: 100, monotonic: true,
      ticksRaw: [10, 30, 55, 80, 100],
      stops: [
        [5, 138, 72, 28, 185],    [18, 164, 102, 44, 155],  [32, 142, 118, 84, 95],
        [48, 100, 116, 139, 45],  [62, 86, 198, 136, 155],  [74, 32, 196, 118, 200],
        [84, 13, 162, 162, 226],  [92, 24, 148, 224, 240],  [97, 138, 214, 254, 248],
        [100, 236, 248, 255, 252]
      ]
    },
    wspd: {
      label: 'Wind Speed', minVal: 10, maxVal: 125, unit: 'kt', clampMin: 0, monotonic: false,
      ticksRaw: [10, 35, 65, 95, 125],
      stops: [
        [0, 15, 23, 42, 0],       [10, 25, 52, 118, 0],     [15, 37, 99, 235, 118],
        [24, 14, 165, 233, 178],  [35, 34, 197, 124, 200],  [48, 238, 202, 22, 218],
        [62, 249, 120, 22, 230],  [78, 232, 44, 46, 240],   [95, 214, 52, 208, 246],
        [112, 196, 132, 252, 250],[130, 255, 248, 255, 254]
      ]
    },
    prcp: {
      label: 'Precip Rate', minVal: 0.1, maxVal: 65, unit: 'mm/hr', clampMin: 0, monotonic: true,
      isLogPrcp: true,
      ticksRaw: [0.1, 0.5, 1.25, 4, 11, 22, 40],
      stops: [
        [0.10, 158, 248, 148, 210], [0.47, 112, 234, 108, 222],
        [0.51, 52, 206, 62, 232],   [1.20, 30, 172, 44, 238],
        [1.28, 16, 132, 30, 242],   [3.85, 10, 96, 22, 246],
        [4.12, 252, 228, 42, 248],  [10.5, 245, 158, 14, 250],
        [11.3, 242, 72, 34, 252],   [21.2, 204, 24, 24, 253],
        [22.6, 156, 18, 36, 254],   [38.8, 124, 16, 68, 254],
        [40.8, 217, 56, 238, 255],  [65.0, 176, 38, 255, 255]
      ]
    }
  };

  var LUT_SIZE = 1024;
  Object.keys(COLOR_RAMPS).forEach(function (k) {
    var cfg = COLOR_RAMPS[k];
    var lut = new Uint8Array(LUT_SIZE * 4);
    if (cfg.isLogPrcp) {
      lut[0] = 0; lut[1] = 0; lut[2] = 0; lut[3] = 0;
      for (var p = 1; p < LUT_SIZE; p++) {
        var u = (p - 1) / (LUT_SIZE - 2);
        var mm = normToPrcp(u);
        var pRgba = sampleStops(mm, cfg.stops);
        var p4 = p << 2;
        lut[p4] = pRgba[1]; lut[p4 + 1] = pRgba[2]; lut[p4 + 2] = pRgba[3]; lut[p4 + 3] = pRgba[4];
      }
    } else {
      var span = cfg.maxVal - cfg.minVal;
      for (var i = 0; i < LUT_SIZE; i++) {
        var v = cfg.minVal + (i / (LUT_SIZE - 1)) * span;
        var rgba = sampleStops(v, cfg.stops);
        var i4 = i << 2;
        lut[i4] = rgba[1]; lut[i4 + 1] = rgba[2]; lut[i4 + 2] = rgba[3]; lut[i4 + 3] = rgba[4];
      }
    }
    cfg.lut = lut;
  });

  function cToDisplay(c) { return useFahrenheit ? (c * 9 / 5 + 32) : c; }

  // --- 3. CIRCULAR PARCEL STATE, 3D TRAJECTORIES & METEOGRAM SERIES ---
  var RING_COUNT = 12;
  var COMPASS_RING = ['E', 'ENE', 'NNE', 'N', 'NNW', 'WNW', 'W', 'WSW', 'SSW', 'S', 'SSE', 'ESE'];
  var windField = null;
  var currentTIdx = 168;
  var anchorTIdx = 168;
  var selectedParcelIdx = 0;
  var playTimer = null;

  var centerSeed = { lat: 36.5, lon: -100.0 };
  var seedOffsets = [];
  var trajectories = [];
  var baselineNoConvTraj = null; // Comparison reference when convection is ON
  var activeMeteogram = null;

  var parcelSelectEl = document.getElementById('parcelSelect');
  (function populateParcelDropdown() {
    var opt0 = document.createElement('option');
    opt0.value = '0';
    opt0.textContent = 'Center Parcel (#0)';
    parcelSelectEl.appendChild(opt0);
    for (var i = 1; i <= RING_COUNT; i++) {
      var opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = 'Ring #' + i + ' (' + COMPASS_RING[i - 1] + ')';
      parcelSelectEl.appendChild(opt);
    }
  })();

  function defaultCircleRadiusDeg() { return 0.9; }

  function initCircularOffsets(radiusDeg) {
    seedOffsets = [{ dyDeg: 0, dxDeg: 0 }];
    for (var k = 0; k < RING_COUNT; k++) {
      var theta = (k / RING_COUNT) * Math.PI * 2;
      seedOffsets.push({
        dyDeg: radiusDeg * Math.sin(theta),
        dxDeg: radiusDeg * Math.cos(theta)
      });
    }
  }
  initCircularOffsets(0.9);

  function seedLatLon(idx) {
    var off = seedOffsets[idx];
    var cosLat = Math.max(0.2, Math.cos(centerSeed.lat * DEG2RAD));
    return {
      lat: centerSeed.lat + off.dyDeg,
      lon: centerSeed.lon + off.dxDeg / cosLat
    };
  }

  function refreshActiveMeteogram() {
    if (!windField || !trajectories.length) {
      activeMeteogram = null;
      return;
    }
    var selLL = seedLatLon(selectedParcelIdx);
    if (enableConvection && enableVertical3D) {
      baselineNoConvTraj = Engine.computeSingleTrajectory(
        windField, selLL.lat, selLL.lon, anchorTIdx,
        { enable3D: true, enableConvection: false }
      );
    } else {
      baselineNoConvTraj = null;
    }
    activeMeteogram = Engine.extractParcelMeteogram(
      windField,
      trajectories[selectedParcelIdx],
      anchorTIdx,
      baselineNoConvTraj
    );
    drawMeteogram();
  }

  function recomputeAllTrajectories() {
    if (!windField) return;
    var physOpts = { enable3D: enableVertical3D, enableConvection: enableConvection };
    trajectories = seedOffsets.map(function (_, idx) {
      var ll = seedLatLon(idx);
      return Engine.computeSingleTrajectory(windField, ll.lat, ll.lon, anchorTIdx, physOpts);
    });
    refreshActiveMeteogram();
  }

  function selectParcel(idx) {
    selectedParcelIdx = Math.max(0, Math.min(seedOffsets.length - 1, idx));
    parcelSelectEl.value = String(selectedParcelIdx);
    refreshActiveMeteogram();
    drawAll();
  }

  function placeParcelAtMapCenter() {
    if (!windField) return;
    var rDeg = defaultCircleRadiusDeg();
    var padLat = Math.max(rDeg * 1.2, windField.dLat * 0.35);
    var padLon = Math.max(rDeg * 1.5, windField.dLon * 0.35);

    centerSeed.lat = Math.max(windField.minLat + padLat, Math.min(windField.maxLat - padLat, view.lat));
    centerSeed.lon = Math.max(windField.minLon + padLon, Math.min(windField.maxLon - padLon, view.lon));
    anchorTIdx = currentTIdx;

    initCircularOffsets(rDeg);
    recomputeAllTrajectories();
    updateTimelineUI(currentTIdx);
    log('Anchored 3D parcel cluster at map center, tIdx=' + anchorTIdx +
      ' (' + centerSeed.lat.toFixed(2) + '°, ' + centerSeed.lon.toFixed(2) + '°, ' + windField.level + ')', 'log-ok');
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
    var prcpBarMaxNorm = 6 / 7;

    for (var x = 0; x < cbC.width; x++) {
      var frac = x / (cbC.width - 1);
      var val = cfg.isLogPrcp
        ? normToPrcp(frac * prcpBarMaxNorm)
        : (cfg.minVal + frac * (cfg.maxVal - cfg.minVal));
      var rgba = sampleStops(val, cfg.stops);
      var alpha = Math.max(185, rgba[4]);
      for (var y = 0; y < cbC.height; y++) {
        var p = (y * cbC.width + x) * 4;
        img.data[p] = rgba[1]; img.data[p + 1] = rgba[2]; img.data[p + 2] = rgba[3]; img.data[p + 3] = alpha;
      }
    }
    cbCtx.putImageData(img, 0, 0);

    var lvlTag = '';
    if (windField) {
      if (activeShadedField === 'prcp') lvlTag = 'Surface';
      else if (activeShadedField === 'pwat') lvlTag = 'Total Column';
      else if (windField.level === '10m' && (activeShadedField === 'td' || activeShadedField === 'temp' || activeShadedField === 'rh')) lvlTag = '2m';
      else lvlTag = windField.level;
    }
    document.getElementById('cbLabel').textContent = cfg.label + (lvlTag ? ' (' + lvlTag + ')' : '');
    document.getElementById('cbUnit').textContent = cfg.unit || (useFahrenheit ? '°F' : '°C');

    var ticksEl = document.getElementById('cbTicks');
    ticksEl.innerHTML = '';
    if (cfg.isLogPrcp) {
      cfg.ticksRaw.forEach(function (tVal, idx) {
        var sp = document.createElement('span');
        sp.textContent = idx === cfg.ticksRaw.length - 1 ? (tVal + '+') : String(tVal);
        ticksEl.appendChild(sp);
      });
    } else if (cfg.isTemp) {
      for (var k = 0; k <= 4; k++) {
        var vC = cfg.minVal + (k / 4) * (cfg.maxVal - cfg.minVal);
        var spT = document.createElement('span');
        spT.textContent = Math.round(cToDisplay(vC));
        ticksEl.appendChild(spT);
      }
    } else {
      cfg.ticksRaw.forEach(function (tVal) {
        var spR = document.createElement('span');
        spR.textContent = Math.round(tVal);
        ticksEl.appendChild(spR);
      });
    }
  }

  // --- 4. FIXED & DOMAIN-CLIPPED MARCHING SQUARES CONTOUR ENGINE ---
  // Case 12 (0b1100: top corners >= lvl, bottom corners < lvl) crosses LEFT (3) and RIGHT (1) edges: [[3, 1]]!
  var MS_EDGES = [
    [],             // 0: 0000
    [[3, 0]],       // 1: 0001 (BL)
    [[0, 1]],       // 2: 0010 (BR)
    [[3, 1]],       // 3: 0011 (BL + BR)
    [[1, 2]],       // 4: 0100 (TR)
    [[3, 2], [0, 1]], // 5: 0101 (saddle)
    [[0, 2]],       // 6: 0110 (BR + TR)
    [[3, 2]],       // 7: 0111
    [[2, 3]],       // 8: 1000 (TL)
    [[0, 2]],       // 9: 1001 (BL + TL)
    [[3, 0], [1, 2]], // 10: 1010 (saddle)
    [[1, 2]],       // 11: 1011
    [[3, 1]],       // 12: 1100 (TL + TR -> horizontal left-to-right edge crossing!)
    [[0, 1]],       // 13: 1101
    [[3, 0]],       // 14: 1110
    []              // 15: 1111
  ];

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : (isFinite(v) ? v : 0.5));
  }

  function drawContours(upsampled, interval, styleOpts) {
    var wf = windField;
    var mLat = upsampled.mLat, mLon = upsampled.mLon, grid = upsampled.grid;
    var subLat = (wf.maxLat - wf.minLat) / (mLat - 1);
    var subLon = (wf.maxLon - wf.minLon) / (mLon - 1);

    var rStart = 1, rEnd = mLat - 2;
    var cStart = 1, cEnd = mLon - 2;
    var minAbsLat = styleOpts.minAbsLat || 0;

    var firstLvl = Math.ceil(upsampled.minV / interval) * interval;
    var placedLabels = [];
    var W = canvas.width, H = canvas.height;

    // Hard clip all contour strokes & labels strictly inside the projected model domain box
    var clipNW = project(wf.maxLat, wf.minLon);
    var clipSE = project(wf.minLat, wf.maxLon);
    var maxCellPxSpan = Math.max(80, subLon * view.scale * 4.5);

    ctx.save();
    ctx.beginPath();
    ctx.rect(clipNW[0], clipNW[1], clipSE[0] - clipNW[0], clipSE[1] - clipNW[1]);
    ctx.clip();

    for (var lvl = firstLvl; lvl <= upsampled.maxV; lvl += interval) {
      var isMajor = (Math.round(lvl / interval) % 2 === 0);
      var isHighlight = (styleOpts.highlightVal !== undefined && Math.abs(lvl - styleOpts.highlightVal) < 0.01);

      ctx.save();
      ctx.strokeStyle = isHighlight ? '#38bdf8' : styleOpts.color;
      ctx.lineWidth = isHighlight ? 2.3 : (isMajor ? styleOpts.majorWidth : styleOpts.minorWidth);
      if (styleOpts.dashed && !isHighlight) ctx.setLineDash([5, 4]);

      ctx.beginPath();
      var lvlLabels = [];
      var segCount = 0;

      for (var r = rStart; r < rEnd; r++) {
        var lat0 = wf.minLat + r * subLat, lat1 = lat0 + subLat;
        if (minAbsLat > 0 && Math.abs(0.5 * (lat0 + lat1)) < minAbsLat) continue;

        for (var c = cStart; c < cEnd; c++) {
          var v00 = grid[r][c], v10 = grid[r][c + 1];
          var v11 = grid[r + 1][c + 1], v01 = grid[r + 1][c];

          var cellMin = Math.min(v00, v10, v11, v01);
          var cellMax = Math.max(v00, v10, v11, v01);
          if (lvl < cellMin || lvl > cellMax || (cellMax - cellMin) < interval * 0.018) continue;

          var code = (v00 >= lvl ? 1 : 0) | (v10 >= lvl ? 2 : 0) | (v11 >= lvl ? 4 : 0) | (v01 >= lvl ? 8 : 0);
          if (code === 0 || code === 15) continue;

          var lon0 = wf.minLon + c * subLon, lon1 = lon0 + subLon;

          var pairs = MS_EDGES[code];
          if (code === 5 || code === 10) {
            var centerAvg = 0.25 * (v00 + v10 + v11 + v01);
            if ((code === 5 && centerAvg < lvl) || (code === 10 && centerAvg >= lvl)) {
              pairs = [[3, 0], [1, 2]];
            } else {
              pairs = [[3, 2], [0, 1]];
            }
          }

          function edgePt(edgeId) {
            var f;
            if (edgeId === 0) {
              f = clamp01((lvl - v00) / ((v10 - v00) || 1e-6));
              return project(lat0, lon0 + f * subLon);
            }
            if (edgeId === 1) {
              f = clamp01((lvl - v10) / ((v11 - v10) || 1e-6));
              return project(lat0 + f * subLat, lon1);
            }
            if (edgeId === 2) {
              f = clamp01((lvl - v01) / ((v11 - v01) || 1e-6));
              return project(lat1, lon0 + f * subLon);
            }
            f = clamp01((lvl - v00) / ((v01 - v00) || 1e-6));
            return project(lat0 + f * subLat, lon0);
          }

          for (var p = 0; p < pairs.length; p++) {
            var a = edgePt(pairs[p][0]);
            var b = edgePt(pairs[p][1]);
            if (Math.hypot(b[0] - a[0], b[1] - a[1]) > maxCellPxSpan) continue;

            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
            segCount++;

            if (r > 3 && r < mLat - 4 && c > 3 && c < mLon - 4 && (segCount % 20 === 8)) {
              var mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]);
              if (mx > 45 && mx < W - 45 && my > 35 && my < H - 85) {
                var clear = true;
                for (var q = 0; q < placedLabels.length; q++) {
                  if (Math.hypot(mx - placedLabels[q][0], my - placedLabels[q][1]) < 155) { clear = false; break; }
                }
                if (clear) {
                  placedLabels.push([mx, my]);
                  lvlLabels.push([mx, my]);
                }
              }
            }
          }
        }
      }
      ctx.stroke();
      ctx.restore();

      if (lvlLabels.length) {
        var txt = String(Math.round(lvl));
        ctx.save();
        ctx.font = 'bold 10px sans-serif';
        var tw = ctx.measureText(txt).width + 6;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (var li = 0; li < lvlLabels.length; li++) {
          var lp = lvlLabels[li];
          ctx.fillStyle = 'rgba(11, 18, 33, 0.85)';
          ctx.fillRect(lp[0] - tw * 0.5, lp[1] - 6.5, tw, 13);
          ctx.fillStyle = isHighlight ? '#38bdf8' : styleOpts.labelColor;
          ctx.fillText(txt, lp[0], lp[1]);
        }
        ctx.restore();
      }
    }

    ctx.restore();
  }

  function drawWindBarb(x, y, uMs, vMs, lat) {
    var spdKt = Math.hypot(uMs, vMs) * 1.94384;
    if (spdKt < 2.5) {
      ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.stroke();
      return;
    }
    var len = 20;
    var mag = Math.hypot(uMs, vMs);
    var ux = -uMs / mag, uy = vMs / mag;
    var hemi = lat >= 0 ? 1 : -1;
    var px = -uy * hemi, py = ux * hemi;

    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + ux * len, y + uy * len); ctx.stroke();

    var rem = Math.round(spdKt / 5) * 5;
    var pos = len, barbLen = 7.2;

    while (rem >= 50) {
      var b1x = x + ux * pos, b1y = y + uy * pos;
      var b2x = x + ux * (pos - 4.5), b2y = y + uy * (pos - 4.5);
      ctx.beginPath();
      ctx.moveTo(b1x, b1y);
      ctx.lineTo(b1x + px * barbLen + ux * 1.5, b1y + py * barbLen + uy * 1.5);
      ctx.lineTo(b2x, b2y);
      ctx.closePath();
      ctx.fill();
      rem -= 50; pos -= 5.5;
    }
    while (rem >= 10) {
      var fx = x + ux * pos, fy = y + uy * pos;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + px * barbLen + ux * 2.2, fy + py * barbLen + uy * 2.2);
      ctx.stroke();
      rem -= 10; pos -= 3.5;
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

  function traceSmoothClosedRing(pts) {
    var n = pts.length;
    if (n < 3) return;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 0; i < n; i++) {
      var p0 = pts[(i - 1 + n) % n];
      var p1 = pts[i];
      var p2 = pts[(i + 1) % n];
      var p3 = pts[(i + 2) % n];

      var segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      var maxTan = segLen * 0.45;

      var t1x = (p2[0] - p0[0]) / 6, t1y = (p2[1] - p0[1]) / 6;
      var d1 = Math.hypot(t1x, t1y);
      if (d1 > maxTan && d1 > 1e-5) { t1x *= maxTan / d1; t1y *= maxTan / d1; }

      var t2x = (p3[0] - p1[0]) / 6, t2y = (p3[1] - p1[1]) / 6;
      var d2 = Math.hypot(t2x, t2y);
      if (d2 > maxTan && d2 > 1e-5) { t2x *= maxTan / d2; t2y *= maxTan / d2; }

      ctx.bezierCurveTo(p1[0] + t1x, p1[1] + t1y, p2[0] - t2x, p2[1] - t2y, p2[0], p2[1]);
    }
    ctx.closePath();
  }

  // --- 5. TWO-TRACK INTERACTIVE ALONG-PARCEL METEOGRAM RENDERER ---
  var meteoCanvas = document.getElementById('meteoCanvas');
  var mCtx = meteoCanvas.getContext('2d');
  var meteoReadoutEl = document.getElementById('meteoReadout');
  var meteoChartBox = { x0: 48, x1: 790, tMin: 0, tMax: 335 };

  function getMeteoTimeBounds() {
    if (!windField) return { tStart: 0, tEnd: 335 };
    var numT = windField.times.length;
    if (meteoSpanHrs >= 330) return { tStart: 0, tEnd: numT - 1 };

    var centerIdx = (meteoCenterMode === 'active') ? currentTIdx : anchorTIdx;
    var half = meteoSpanHrs; // ±24h, ±48h, ±72h, ±168h
    var tStart = Math.max(0, centerIdx - half);
    var tEnd = Math.min(numT - 1, centerIdx + half);

    if (tEnd - tStart < Math.min(numT - 1, half * 2)) {
      if (tStart === 0) tEnd = Math.min(numT - 1, half * 2);
      else if (tEnd === numT - 1) tStart = Math.max(0, numT - 1 - half * 2);
    }
    return { tStart: tStart, tEnd: Math.max(tStart + 4, tEnd) };
  }

  function updateMeteoReadout(tIdx) {
    if (!activeMeteogram || !windField) return;
    var s = activeMeteogram.series;
    var idx = Math.max(0, Math.min(windField.times.length - 1, tIdx));
    if (activeMeteogram.clipped[idx] || isNaN(s.pHpa[idx])) {
      meteoReadoutEl.innerHTML = '<span style="color:#f87171;">Parcel #' + selectedParcelIdx + ' exited domain bounds at this timestamp.</span>';
      return;
    }

    var dtStr = new Date(windField.times[idx] * 1000).toISOString().slice(5, 16).replace('T', ' ') + 'Z';
    var relH = activeMeteogram.relHours[idx];
    var relStr = (relH >= 0 ? '+' : '') + Math.round(relH) + 'h';
    var uSym = useFahrenheit ? '°F' : '°C';
    var convBadge = activeMeteogram.convecting[idx]
      ? ' &nbsp;<b style="color:#fb923c;">⚡ CONVECTIVE UPDRAFT</b>'
      : '';

    meteoReadoutEl.innerHTML =
      '<b style="color:#facc15;">Parcel #' + selectedParcelIdx + '</b> [' + dtStr + ' | Δt ' + relStr + '] &nbsp;' +
      '<b>Pos:</b> ' + activeMeteogram.lat[idx].toFixed(1) + '°N, ' + activeMeteogram.lon[idx].toFixed(1) + '°E &nbsp;|&nbsp; ' +
      '<b style="color:#38bdf8;">Level:</b> ' + Math.round(s.pHpa[idx]) + ' hPa (' + s.zKm[idx].toFixed(2) + ' km) &nbsp;|&nbsp; ' +
      '<b>T/Td:</b> ' + cToDisplay(s.temp[idx]).toFixed(1) + '/' + cToDisplay(s.td[idx]).toFixed(1) + uSym + ' (' + Math.round(s.rh[idx]) + '% RH) &nbsp;|&nbsp; ' +
      '<b>Wind:</b> ' + Math.round(s.wspdKt[idx]) + ' kt &nbsp;|&nbsp; ' +
      '<b>Dist:</b> ' + Math.round(s.distFromSeedKm[idx]) + ' km' + convBadge;
  }

  function drawMeteogram() {
    var panel = document.getElementById('meteogramPanel');
    if (!meteogramOpen || !activeMeteogram || !windField) return;

    var rect = meteoCanvas.getBoundingClientRect();
    var cssW = Math.max(320, Math.round(rect.width || 820));
    var cssH = Math.max(180, Math.round(rect.height || 215));
    var dpr = Math.min(2, window.devicePixelRatio || 1);

    if (meteoCanvas.width !== Math.round(cssW * dpr) || meteoCanvas.height !== Math.round(cssH * dpr)) {
      meteoCanvas.width = Math.round(cssW * dpr);
      meteoCanvas.height = Math.round(cssH * dpr);
    }

    mCtx.save();
    mCtx.scale(dpr, dpr);
    mCtx.fillStyle = '#060c18';
    mCtx.fillRect(0, 0, cssW, cssH);

    var padL = 48, padR = 48, padT = 13, padB = 22, gapMid = 16;
    var plotW = cssW - padL - padR;
    var availH = cssH - padT - padB - gapMid;
    var h1 = Math.round(availH * 0.53); // Track 1: Vertical Pressure / Altitude
    var h2 = availH - h1;               // Track 2: T/Td or Speed/Dist + Precip
    var y1Top = padT, y1Bot = y1Top + h1;
    var y2Top = y1Bot + gapMid, y2Bot = y2Top + h2;

    var bounds = getMeteoTimeBounds();
    var tStart = bounds.tStart, tEnd = bounds.tEnd;
    var tSpan = Math.max(1, tEnd - tStart);
    meteoChartBox = { x0: padL, x1: padL + plotW, tMin: tStart, tMax: tEnd };

    function tToX(t) { return padL + ((t - tStart) / tSpan) * plotW; }

    var lnPBot = Math.log(1025), lnPTop = Math.log(210);
    function pToY1(pHpa) {
      var p = Math.max(210, Math.min(1025, pHpa));
      return y1Bot - ((lnPBot - Math.log(p)) / (lnPBot - lnPTop)) * h1;
    }

    var s = activeMeteogram.series;

    // Track backgrounds
    mCtx.fillStyle = '#0a1324';
    mCtx.fillRect(padL, y1Top, plotW, h1);
    mCtx.fillRect(padL, y2Top, plotW, h2);

    // 1. Convective Updraft Highlight Columns across Track 1
    for (var tc = tStart; tc <= tEnd; tc++) {
      if (activeMeteogram.convecting[tc]) {
        var cx0 = tToX(Math.max(tStart, tc - 0.5));
        var cx1 = tToX(Math.min(tEnd, tc + 0.5));
        mCtx.fillStyle = 'rgba(251, 146, 60, 0.20)';
        mCtx.fillRect(cx0, y1Top, Math.max(2, cx1 - cx0), h1);
      }
    }

    // 2. Track 1 Isobaric Grid Lines & Left/Right Labels (hPa & ~km)
    var pLevels = [1000, 850, 700, 500, 350, 250];
    var zApprox = { 1000: '0.1km', 850: '1.5km', 700: '3.0km', 500: '5.6km', 350: '8.1km', 250: '10.4km' };
    mCtx.font = '9.5px sans-serif';
    mCtx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
    mCtx.lineWidth = 0.8;

    pLevels.forEach(function (pl) {
      var py = pToY1(pl);
      mCtx.beginPath(); mCtx.moveTo(padL, py); mCtx.lineTo(padL + plotW, py); mCtx.stroke();
      mCtx.fillStyle = '#94a3b8';
      mCtx.textAlign = 'right';
      mCtx.fillText(pl + '', padL - 5, py + 3);
      mCtx.textAlign = 'left';
      mCtx.fillStyle = '#64748b';
      mCtx.fillText(zApprox[pl], padL + plotW + 5, py + 3);
    });

    // Surface Pressure Floor Polygon in Track 1
    mCtx.save();
    mCtx.beginPath();
    var startedSfc = false;
    var lastValidX = padL;
    for (var ts = tStart; ts <= tEnd; ts++) {
      if (isNaN(s.pSurfHpa[ts])) continue;
      var sx = tToX(ts), sy = pToY1(s.pSurfHpa[ts]);
      if (!startedSfc) { mCtx.moveTo(sx, y1Bot); mCtx.lineTo(sx, sy); startedSfc = true; }
      else mCtx.lineTo(sx, sy);
      lastValidX = sx;
    }
    if (startedSfc) {
      mCtx.lineTo(lastValidX, y1Bot);
      mCtx.closePath();
      mCtx.fillStyle = 'rgba(71, 85, 105, 0.28)';
      mCtx.fill();
    }
    mCtx.restore();

    // Non-Convective Ghost Baseline Curve (dashed) when Convection is ON
    if (s.pNoConvHpa) {
      mCtx.save();
      mCtx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
      mCtx.lineWidth = 1.4;
      mCtx.setLineDash([4, 3]);
      mCtx.beginPath();
      var penDown = false;
      for (var tg = tStart; tg <= tEnd; tg++) {
        var pg = s.pNoConvHpa[tg];
        if (isNaN(pg)) { penDown = false; continue; }
        var gx = tToX(tg), gy = pToY1(pg);
        if (!penDown) { mCtx.moveTo(gx, gy); penDown = true; }
        else mCtx.lineTo(gx, gy);
      }
      mCtx.stroke();
      mCtx.restore();
    }

    // Active Parcel Vertical Pressure Curve (colored gold/orange during convection, cyan-green otherwise)
    mCtx.save();
    mCtx.lineWidth = 2.2;
    mCtx.strokeStyle = '#38bdf8';
    mCtx.beginPath();
    var pDown = false;
    for (var tp = tStart; tp <= tEnd; tp++) {
      var pv = s.pHpa[tp];
      if (isNaN(pv) || activeMeteogram.clipped[tp]) { pDown = false; continue; }
      var px = tToX(tp), pyv = pToY1(pv);
      if (!pDown) { mCtx.moveTo(px, pyv); pDown = true; }
      else mCtx.lineTo(px, pyv);
    }
    mCtx.stroke();

    // Highlight convective ascent segments in bright orange
    mCtx.strokeStyle = '#fb923c';
    mCtx.lineWidth = 2.8;
    mCtx.beginPath();
    for (var tc2 = Math.max(tStart, 1); tc2 <= tEnd; tc2++) {
      if (activeMeteogram.convecting[tc2] && !isNaN(s.pHpa[tc2]) && !isNaN(s.pHpa[tc2 - 1])) {
        mCtx.moveTo(tToX(tc2 - 1), pToY1(s.pHpa[tc2 - 1]));
        mCtx.lineTo(tToX(tc2), pToY1(s.pHpa[tc2]));
      }
    }
    mCtx.stroke();
    mCtx.restore();

    // Track 1 Header Label
    mCtx.font = 'bold 10px sans-serif';
    mCtx.fillStyle = '#e2e8f0';
    mCtx.textAlign = 'left';
    mCtx.fillText(
      'VERTICAL: Pressure (hPa) & Alt (km)' + (s.pNoConvHpa ? '  [Dashed = No-Convection Baseline]' : ''),
      padL + 6, y1Top + 12
    );

    // 3. Track 2: Precip Bars + (Thermo T/Td OR Kinematic Speed/Distance)
    var barW = Math.max(1.5, (plotW / tSpan) * 0.72);
    for (var tpr = tStart; tpr <= tEnd; tpr++) {
      var pr = s.prcp[tpr];
      if (!pr || isNaN(pr) || pr < 0.08) continue;
      var bh = Math.min(h2 * 0.85, (Math.min(15, pr) / 15) * (h2 * 0.85));
      mCtx.fillStyle = 'rgba(34, 197, 94, 0.34)';
      mCtx.fillRect(tToX(tpr) - barW * 0.5, y2Bot - bh, barW, bh);
    }

    if (meteoTrack2Mode === 'thermo') {
      var minT = Infinity, maxT = -Infinity;
      for (var tt = tStart; tt <= tEnd; tt++) {
        if (isNaN(s.temp[tt])) continue;
        var dispT = cToDisplay(s.temp[tt]);
        var dispTd = cToDisplay(s.td[tt]);
        if (dispTd < minT) minT = dispTd;
        if (dispT > maxT) maxT = dispT;
      }
      if (!isFinite(minT)) { minT = 0; maxT = 60; }
      var padTemp = Math.max(5, (maxT - minT) * 0.15);
      minT = Math.floor((minT - padTemp) / 5) * 5;
      maxT = Math.ceil((maxT + padTemp) / 5) * 5;
      if (maxT - minT < 10) maxT = minT + 10;

      function tempToY2(valDisp) {
        return y2Bot - ((valDisp - minT) / (maxT - minT)) * h2;
      }

      // Horizontal grid + freezing line
      mCtx.strokeStyle = 'rgba(51, 65, 85, 0.42)';
      mCtx.lineWidth = 0.8;
      mCtx.font = '9.5px sans-serif';
      for (var g = 0; g <= 3; g++) {
        var tv = minT + (g / 3) * (maxT - minT);
        var gy2 = tempToY2(tv);
        mCtx.beginPath(); mCtx.moveTo(padL, gy2); mCtx.lineTo(padL + plotW, gy2); mCtx.stroke();
        mCtx.fillStyle = '#94a3b8';
        mCtx.textAlign = 'right';
        mCtx.fillText(Math.round(tv) + (useFahrenheit ? '°F' : '°C'), padL - 5, gy2 + 3);
      }

      var freezeVal = useFahrenheit ? 32 : 0;
      if (freezeVal >= minT && freezeVal <= maxT) {
        var fyz = tempToY2(freezeVal);
        mCtx.save();
        mCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        mCtx.setLineDash([3, 3]);
        mCtx.beginPath(); mCtx.moveTo(padL, fyz); mCtx.lineTo(padL + plotW, fyz); mCtx.stroke();
        mCtx.restore();
      }

      // Dewpoint curve (#4ade80) & Temperature curve (#fb7185)
      function drawTSeries(arrC, color) {
        mCtx.strokeStyle = color;
        mCtx.lineWidth = 1.9;
        mCtx.beginPath();
        var down = false;
        for (var k = tStart; k <= tEnd; k++) {
          if (isNaN(arrC[k]) || activeMeteogram.clipped[k]) { down = false; continue; }
          var x = tToX(k), y = tempToY2(cToDisplay(arrC[k]));
          if (!down) { mCtx.moveTo(x, y); down = true; }
          else mCtx.lineTo(x, y);
        }
        mCtx.stroke();
      }
      drawTSeries(s.td, '#4ade80');
      drawTSeries(s.temp, '#fb7185');

      // Right axis label for Precip Rate
      mCtx.fillStyle = '#4ade80';
      mCtx.textAlign = 'left';
      mCtx.fillText('15mm/h', padL + plotW + 4, y2Top + 10);
      mCtx.fillText('0mm/h', padL + plotW + 4, y2Bot);

      mCtx.font = 'bold 10px sans-serif';
      mCtx.fillStyle = '#fb7185';
      mCtx.fillText('Temp', padL + 6, y2Top + 12);
      mCtx.fillStyle = '#4ade80';
      mCtx.fillText('Dewpoint & Precip Bars', padL + 42, y2Top + 12);
    } else {
      // Kinematic Track: Wind/Ground Speed (kt, left) & Cumulative Distance from Seed (km, right)
      var maxSpd = 30, maxDist = 500;
      for (var tk = tStart; tk <= tEnd; tk++) {
        if (!isNaN(s.wspdKt[tk]) && s.wspdKt[tk] > maxSpd) maxSpd = s.wspdKt[tk];
        if (!isNaN(s.distFromSeedKm[tk]) && s.distFromSeedKm[tk] > maxDist) maxDist = s.distFromSeedKm[tk];
      }
      maxSpd = Math.ceil((maxSpd * 1.12) / 10) * 10;
      maxDist = Math.ceil((maxDist * 1.12) / 200) * 200;

      function spdToY2(kt) { return y2Bot - (kt / maxSpd) * h2; }
      function distToY2(km) { return y2Bot - (km / maxDist) * h2; }

      mCtx.strokeStyle = 'rgba(51, 65, 85, 0.42)';
      mCtx.lineWidth = 0.8;
      mCtx.font = '9.5px sans-serif';
      for (var gk = 0; gk <= 3; gk++) {
        var frac = gk / 3;
        var gyk = y2Bot - frac * h2;
        mCtx.beginPath(); mCtx.moveTo(padL, gyk); mCtx.lineTo(padL + plotW, gyk); mCtx.stroke();
        mCtx.fillStyle = '#38bdf8';
        mCtx.textAlign = 'right';
        mCtx.fillText(Math.round(frac * maxSpd) + 'kt', padL - 5, gyk + 3);
        mCtx.fillStyle = '#c084fc';
        mCtx.textAlign = 'left';
        mCtx.fillText(Math.round(frac * maxDist) + 'km', padL + plotW + 4, gyk + 3);
      }

      // Distance curve (#c084fc)
      mCtx.strokeStyle = '#c084fc';
      mCtx.lineWidth = 1.7;
      mCtx.beginPath();
      var dDown = false;
      for (var tdIdx = tStart; tdIdx <= tEnd; tdIdx++) {
        if (isNaN(s.distFromSeedKm[tdIdx]) || activeMeteogram.clipped[tdIdx]) { dDown = false; continue; }
        var dx = tToX(tdIdx), dy = distToY2(s.distFromSeedKm[tdIdx]);
        if (!dDown) { mCtx.moveTo(dx, dy); dDown = true; }
        else mCtx.lineTo(dx, dy);
      }
      mCtx.stroke();

      // Speed curve (#38bdf8)
      mCtx.strokeStyle = '#38bdf8';
      mCtx.lineWidth = 1.9;
      mCtx.beginPath();
      var sDown = false;
      for (var tsIdx = tStart; tsIdx <= tEnd; tsIdx++) {
        if (isNaN(s.wspdKt[tsIdx]) || activeMeteogram.clipped[tsIdx]) { sDown = false; continue; }
        var sx2 = tToX(tsIdx), sy2 = spdToY2(s.wspdKt[tsIdx]);
        if (!sDown) { mCtx.moveTo(sx2, sy2); sDown = true; }
        else mCtx.lineTo(sx2, sy2);
      }
      mCtx.stroke();

      mCtx.font = 'bold 10px sans-serif';
      mCtx.textAlign = 'left';
      mCtx.fillStyle = '#38bdf8';
      mCtx.fillText('HORIZONTAL: Speed (kt)', padL + 6, y2Top + 12);
      mCtx.fillStyle = '#c084fc';
      mCtx.fillText('& Distance from Seed (km)', padL + 132, y2Top + 12);
    }

    // 4. Time X-Axis Ticks & Vertical Reference Markers (Now, Seed t0, Active Slider t, Hover)
    var tickStepHrs = tSpan <= 54 ? 6 : (tSpan <= 110 ? 12 : (tSpan <= 200 ? 24 : 48));
    mCtx.font = '9.5px sans-serif';
    mCtx.textAlign = 'center';
    mCtx.fillStyle = '#94a3b8';

    for (var tx = tStart; tx <= tEnd; tx++) {
      var relHr = Math.round(activeMeteogram.relHours[tx]);
      if (relHr % tickStepHrs === 0) {
        var xx = tToX(tx);
        mCtx.strokeStyle = 'rgba(51, 65, 85, 0.28)';
        mCtx.beginPath();
        mCtx.moveTo(xx, y1Top); mCtx.lineTo(xx, y1Bot);
        mCtx.moveTo(xx, y2Top); mCtx.lineTo(xx, y2Bot);
        mCtx.stroke();

        var dObj = new Date(windField.times[tx] * 1000);
        var lbl = (relHr >= 0 ? '+' : '') + relHr + 'h (' + (dObj.getUTCMonth() + 1) + '/' + dObj.getUTCDate() + ')';
        if (xx > padL + 18 && xx < padL + plotW - 18) {
          mCtx.fillText(lbl, xx, cssH - 6);
        }
      }
    }

    function drawVMarker(idx, color, dash, tag) {
      if (idx < tStart || idx > tEnd) return;
      var vx = tToX(idx);
      mCtx.save();
      mCtx.strokeStyle = color;
      mCtx.lineWidth = dash ? 1.3 : 1.8;
      if (dash) mCtx.setLineDash(dash);
      mCtx.beginPath();
      mCtx.moveTo(vx, y1Top); mCtx.lineTo(vx, y2Bot);
      mCtx.stroke();
      if (tag) {
        mCtx.fillStyle = color;
        mCtx.font = 'bold 9px sans-serif';
        mCtx.textAlign = 'center';
        mCtx.fillText(tag, vx, y1Bot + 11);
      }
      mCtx.restore();
    }

    drawVMarker(windField.nowIdx, 'rgba(56, 189, 248, 0.65)', [2, 3], 'NOW');
    drawVMarker(anchorTIdx, '#4ade80', [4, 3], 'SEED t₀');
    drawVMarker(currentTIdx, '#facc15', null, null);

    // Active playhead dot on Track 1 pressure curve
    if (currentTIdx >= tStart && currentTIdx <= tEnd && !isNaN(s.pHpa[currentTIdx])) {
      var cxCur = tToX(currentTIdx), cyCur = pToY1(s.pHpa[currentTIdx]);
      mCtx.beginPath();
      mCtx.arc(cxCur, cyCur, 4.2, 0, Math.PI * 2);
      mCtx.fillStyle = '#facc15';
      mCtx.fill();
      mCtx.lineWidth = 1.5;
      mCtx.strokeStyle = '#ffffff';
      mCtx.stroke();
    }

    if (meteoHoverTIdx !== null && meteoHoverTIdx >= tStart && meteoHoverTIdx <= tEnd) {
      drawVMarker(meteoHoverTIdx, 'rgba(248, 250, 252, 0.45)', [2, 2], null);
    }

    // Track borders
    mCtx.strokeStyle = '#293b56';
    mCtx.lineWidth = 1;
    mCtx.strokeRect(padL, y1Top, plotW, h1);
    mCtx.strokeRect(padL, y2Top, plotW, h2);

    mCtx.restore();
    updateMeteoReadout(meteoHoverTIdx !== null ? meteoHoverTIdx : currentTIdx);
  }

  // Meteogram Canvas Mouse Scrubbing & Wheel Zoom
  var meteoScrubbing = false;
  function xToMeteoTIdx(clientX) {
    var rect = meteoCanvas.getBoundingClientRect();
    var x = clientX - rect.left;
    var frac = Math.max(0, Math.min(1, (x - meteoChartBox.x0) / Math.max(1, meteoChartBox.x1 - meteoChartBox.x0)));
    return Math.round(meteoChartBox.tMin + frac * (meteoChartBox.tMax - meteoChartBox.tMin));
  }

  meteoCanvas.addEventListener('mousedown', function (e) {
    if (!windField) return;
    meteoScrubbing = true;
    var idx = xToMeteoTIdx(e.clientX);
    timeSlider.value = idx;
    updateTimelineUI(idx);
  });

  meteoCanvas.addEventListener('mousemove', function (e) {
    if (!windField) return;
    var idx = xToMeteoTIdx(e.clientX);
    meteoHoverTIdx = idx;
    if (meteoScrubbing) {
      timeSlider.value = idx;
      updateTimelineUI(idx);
    } else {
      drawMeteogram();
    }
  });

  meteoCanvas.addEventListener('mouseleave', function () {
    meteoHoverTIdx = null;
    drawMeteogram();
  });

  window.addEventListener('mouseup', function () { meteoScrubbing = false; });

  meteoCanvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    var steps = [12, 24, 48, 72, 120, 168, 336];
    var curPos = 0;
    for (var i = 0; i < steps.length; i++) {
      if (meteoSpanHrs >= steps[i]) curPos = i;
    }
    var nextPos = Math.max(0, Math.min(steps.length - 1, curPos + (e.deltaY > 0 ? 1 : -1)));
    meteoSpanHrs = steps[nextPos];
    document.querySelectorAll('#meteoWinGroup .mini-chip').forEach(function (b) {
      b.classList.toggle('active', parseInt(b.getAttribute('data-hrs'), 10) === meteoSpanHrs);
    });
    drawMeteogram();
  }, { passive: false });

  // --- 6. MAIN MAP CANVAS COMPOSITOR ---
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
    if (!windField || !activeShadedField) return null;
    if (activeShadedField === 'pwat' && !windField.hasPwat) return null;

    var wf = windField;
    var tl = unproject(0, 0);
    var br = unproject(canvas.width, canvas.height);

    var visMinLat = Math.max(wf.minLat, br.lat);
    var visMaxLat = Math.min(wf.maxLat, tl.lat);
    var visMinLon = Math.max(wf.minLon, tl.lon);
    var visMaxLon = Math.min(wf.maxLon, br.lon);

    if (visMaxLat - visMinLat < 0.05 || visMaxLon - visMinLon < 0.05) return null;

    var key = [
      wf.modelId, wf.cycleTag, wf.level, wf.nLat, currentTIdx, activeShadedField,
      visMinLat.toFixed(3), visMaxLat.toFixed(3), visMinLon.toFixed(3), visMaxLon.toFixed(3)
    ].join('_');

    if (cachedRasterKey === key && cachedVisBounds) return cachedVisBounds;

    var visBounds = { minLat: visMinLat, maxLat: visMaxLat, minLon: visMinLon, maxLon: visMaxLon };
    var cfg = COLOR_RAMPS[activeShadedField];

    var ymTop = mercY(visMaxLat);
    var ymBot = mercY(visMinLat);
    var ymSpan = ymTop - ymBot;
    for (var py = 0; py < RASTER_H; py++) {
      rasterRowLats[py] = invMercY(ymTop - (py / (RASTER_H - 1)) * ymSpan);
    }

    if (activeShadedField === 'wspd') {
      Engine.sampleRasterBicubic(wf, wf.fields.u, currentTIdx, visBounds, rasterRowLats, RASTER_W, RASTER_H, null, null, false, rasterBufA);
      Engine.sampleRasterBicubic(wf, wf.fields.v, currentTIdx, visBounds, rasterRowLats, RASTER_W, RASTER_H, null, null, false, rasterBufB);
      for (var m = 0; m < rasterBufA.length; m++) {
        rasterBufA[m] = Math.hypot(rasterBufA[m], rasterBufB[m]) * 1.94384;
      }
    } else {
      var srcArr = wf.fields[activeShadedField];
      Engine.sampleRasterBicubic(
        wf, srcArr, currentTIdx, visBounds, rasterRowLats, RASTER_W, RASTER_H,
        cfg.clampMin, cfg.clampMax, cfg.monotonic, rasterBufA
      );
    }

    var lut = cfg.lut;
    var data = offImgData.data;
    var totalPx = RASTER_W * RASTER_H;

    if (cfg.isLogPrcp) {
      var lutScale = LUT_SIZE - 2;
      for (var kp = 0; kp < totalPx; kp++) {
        var mmVal = rasterBufA[kp];
        var pIdx = 0;
        if (mmVal >= 0.1) {
          var uNorm = prcpToNorm(mmVal);
          pIdx = 1 + ((uNorm * lutScale) | 0);
          if (pIdx < 1) pIdx = 1;
          else if (pIdx >= LUT_SIZE) pIdx = LUT_SIZE - 1;
        }
        var lp4 = pIdx << 2;
        var pp4 = kp << 2;
        data[pp4] = lut[lp4]; data[pp4 + 1] = lut[lp4 + 1]; data[pp4 + 2] = lut[lp4 + 2]; data[pp4 + 3] = lut[lp4 + 3];
      }
    } else {
      var minV = cfg.minVal;
      var invSpan = (LUT_SIZE - 1) / (cfg.maxVal - minV);
      for (var k = 0; k < totalPx; k++) {
        var idx = ((rasterBufA[k] - minV) * invSpan) | 0;
        if (idx < 0) idx = 0;
        else if (idx >= LUT_SIZE) idx = LUT_SIZE - 1;
        var l4 = idx << 2;
        var p4 = k << 2;
        data[p4] = lut[l4]; data[p4 + 1] = lut[l4 + 1]; data[p4 + 2] = lut[l4 + 2]; data[p4 + 3] = lut[l4 + 3];
      }
    }

    offCtx.putImageData(offImgData, 0, 0);
    cachedRasterKey = key;
    cachedVisBounds = visBounds;
    return visBounds;
  }

  function drawAll() {
    var W = canvas.width, H = canvas.height;
    var vb = getViewBounds();

    ctx.fillStyle = '#06101e';
    ctx.fillRect(0, 0, W, H);

    drawCulledFeatures(mapData.land, vb, true, '#121f33', null, 0);
    drawCulledFeatures(mapData.lakes, vb, true, '#06101e', '#1e3a5f', 0.7);

    ctx.strokeStyle = 'rgba(51, 65, 85, 0.34)';
    ctx.lineWidth = 0.8;
    ctx.fillStyle = '#475569';
    ctx.font = '10px sans-serif';
    for (var lat = -70; lat <= 70; lat += 10) {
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

    if (windField && activeShadedField) {
      var visB = updateShadedOffscreen();
      if (visB) {
        var pNW = project(visB.maxLat, visB.minLon);
        var pSE = project(visB.minLat, visB.maxLon);
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = activeShadedField === 'prcp' ? 0.84 : 0.70;
        ctx.drawImage(offCanvas, pNW[0], pNW[1], pSE[0] - pNW[0], pSE[1] - pNW[1]);
        ctx.restore();
      }
    }

    drawCulledFeatures(mapData.rivers, vb, false, null, 'rgba(30, 64, 110, 0.55)', 0.8);
    drawCulledFeatures(mapData.states, vb, false, null, 'rgba(148, 163, 184, 0.44)', 0.9);
    drawCulledFeatures(mapData.borders, vb, false, null, 'rgba(226, 232, 240, 0.70)', 1.3);
    drawCulledFeatures(mapData.coast, vb, false, null, 'rgba(241, 245, 249, 0.80)', 1.35);

    ctx.font = '10px sans-serif';
    for (var c = 0; c < CITIES.length; c++) {
      var city = CITIES[c];
      if (view.scale < city.minS) continue;
      if (city.lat < vb.minLat || city.lat > vb.maxLat || city.lon < vb.minLon || city.lon > vb.maxLon) continue;
      var cp = project(city.lat, city.lon);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(cp[0] - 1.5, cp[1] - 1.5, 3, 3);
      ctx.fillStyle = 'rgba(241, 245, 249, 0.88)';
      ctx.fillText(city.n, cp[0] + 5, cp[1] + 3);
    }

    if (!windField) return;

    var dNW = project(windField.maxLat, windField.minLon);
    var dSE = project(windField.minLat, windField.maxLon);
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.3;
    ctx.strokeRect(dNW[0], dNW[1], dSE[0] - dNW[0], dSE[1] - dNW[1]);
    ctx.restore();

    if (showMslpContours) {
      var mslpGrid = Engine.buildUpsampledGrid(windField, windField.fields.mslp, currentTIdx, 4);
      drawContours(mslpGrid, 4, {
        color: 'rgba(253, 224, 71, 0.80)',
        labelColor: '#fde047',
        majorWidth: 1.5,
        minorWidth: 1.0,
        dashed: true
      });
      var r2d = mslpGrid.raw2D;
      var radCheck = windField.nLat >= 18 ? 2 : 1;
      for (var ri = radCheck; ri < windField.nLat - radCheck; ri++) {
        for (var ci = radCheck; ci < windField.nLon - radCheck; ci++) {
          var vCenter = r2d[ri][ci];
          var isMax = true, isMin = true;
          for (var dr = -radCheck; dr <= radCheck; dr++) {
            for (var dc = -radCheck; dc <= radCheck; dc++) {
              if (dr === 0 && dc === 0) continue;
              if (r2d[ri + dr][ci + dc] >= vCenter) isMax = false;
              if (r2d[ri + dr][ci + dc] <= vCenter) isMin = false;
            }
          }
          if ((isMax && vCenter >= 1018) || (isMin && vCenter <= 1006)) {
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

    if (showHeightContours) {
      var ghGrid = Engine.buildUpsampledGrid(windField, windField.fields.gh, currentTIdx, 4);
      var ghLvl = windField.ghLevel;
      var zInt = (ghLvl === '250hPa') ? 12 : (ghLvl === '500hPa' ? 6 : 3);
      var eqCutoff = (ghLvl === '850hPa' || ghLvl === '700hPa') ? 7.5 : 4.0;
      drawContours(ghGrid, zInt, {
        color: 'rgba(226, 232, 240, 0.88)',
        labelColor: '#f8fafc',
        majorWidth: 1.8,
        minorWidth: 1.15,
        dashed: false,
        minAbsLat: eqCutoff,
        highlightVal: ghLvl === '500hPa' ? 540 : undefined
      });
    }

    if (showWindBarbs) {
      ctx.save();
      ctx.strokeStyle = 'rgba(203, 213, 225, 0.62)';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.62)';
      ctx.lineWidth = 1.1;

      var stepMerc = Math.max(2.0, Math.round((48 / view.scale) * 2) / 2);
      var startLon = Math.max(windField.minLon + 0.5, Math.floor(vb.minLon / stepMerc) * stepMerc);
      var endLon = Math.min(windField.maxLon - 0.5, vb.maxLon);

      var ymMin = mercY(Math.max(windField.minLat + 0.5, vb.minLat));
      var ymMax = mercY(Math.min(windField.maxLat - 0.5, vb.maxLat));
      var startYm = Math.ceil(ymMin / stepMerc) * stepMerc;

      for (var ym = startYm; ym <= ymMax; ym += stepMerc) {
        var bLat = invMercY(ym);
        for (var bLon = startLon; bLon <= endLon; bLon += stepMerc) {
          var bw = Engine.getWindAt(windField, bLat, bLon, currentTIdx);
          if (!bw) continue;
          var bp = project(bLat, bLon);
          drawWindBarb(bp[0], bp[1], bw.u, bw.v, bLat);
        }
      }
      ctx.restore();
    }

    if (!trajectories.length) return;

    // Draw trajectory paths (always show selected parcel's trajectory subtly when meteogram is open, or all paths when toggled on)
    for (var i = 0; i < trajectories.length; i++) {
      var isSel = (i === selectedParcelIdx);
      if (!showPaths && !(meteogramOpen && isSel)) continue;

      var tr = trajectories[i];

      ctx.save();
      ctx.strokeStyle = isSel ? 'rgba(216, 180, 254, 0.92)' : 'rgba(192, 132, 252, 0.68)';
      ctx.lineWidth = isSel ? 2.2 : 1.3;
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

      ctx.save();
      ctx.strokeStyle = isSel ? '#facc15' : 'rgba(251, 146, 60, 0.80)';
      ctx.lineWidth = isSel ? 2.4 : 1.5;
      ctx.beginPath();
      for (var tf = anchorTIdx; tf < tr.length; tf++) {
        var pf = project(tr[tf].lat, tr[tf].lon);
        if (tf === anchorTIdx) ctx.moveTo(pf[0], pf[1]);
        else ctx.lineTo(pf[0], pf[1]);
        if (tr[tf].clipped) break;
      }
      ctx.stroke();
      ctx.restore();
    }

    if (trajectories.length > RING_COUNT) {
      var ringPts = [];
      for (var rIdx = 1; rIdx <= RING_COUNT; rIdx++) {
        var rPt = trajectories[rIdx][currentTIdx];
        ringPts.push(project(rPt.lat, rPt.lon));
      }
      ctx.save();
      ctx.fillStyle = 'rgba(34, 197, 94, 0.20)';
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2.0;
      traceSmoothClosedRing(ringPts);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Draggable Seed Nodes & Center Handle (at Seed t0)
    var atSeedTime = (currentTIdx === anchorTIdx);
    ctx.save();
    ctx.globalAlpha = atSeedTime ? 1.0 : 0.42;
    for (var s = 1; s < seedOffsets.length; s++) {
      var sLL = seedLatLon(s);
      var sp = project(sLL.lat, sLL.lon);
      ctx.beginPath();
      ctx.arc(sp[0], sp[1], 4.2, 0, Math.PI * 2);
      ctx.fillStyle = s === selectedParcelIdx ? '#facc15' : '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#0284c7';
      ctx.stroke();
    }
    var cpH = project(centerSeed.lat, centerSeed.lon);
    ctx.beginPath();
    ctx.arc(cpH[0], cpH[1], 7.5, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.lineWidth = 2.3;
    ctx.strokeStyle = selectedParcelIdx === 0 ? '#facc15' : '#ffffff';
    ctx.stroke();
    ctx.restore();

    // Active Parcel Positions at Time t (with gold selection halo + orange convective glow)
    for (var a = 0; a < trajectories.length; a++) {
      var apt = trajectories[a][currentTIdx];
      var ap = project(apt.lat, apt.lon);
      var isSelected = (a === selectedParcelIdx);

      if (apt.convecting) {
        ctx.beginPath();
        ctx.arc(ap[0], ap[1], 9.0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(251, 146, 60, 0.42)';
        ctx.fill();
      }

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(ap[0], ap[1], 8.2, 0, Math.PI * 2);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(ap[0], ap[1], isSelected ? 5.0 : 4.0, 0, Math.PI * 2);
      ctx.fillStyle = apt.clipped ? '#ef4444' : (apt.convecting ? '#fb923c' : (isSelected ? '#facc15' : '#22c55e'));
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  // --- 7. INTERACTION, PARCEL CLICK SELECTION & POINT INSPECTOR ---
  var dragState = null;
  var inspCoords = document.getElementById('inspCoords');
  var inspData = document.getElementById('inspData');

  function updateInspector(lat, lon) {
    inspCoords.textContent = 'Lat: ' + lat.toFixed(2) + '°, Lon: ' + lon.toFixed(2) + '°';
    if (!windField) return;
    var uVal = Engine.bicubicField(windField, windField.fields.u, lat, lon, currentTIdx, null, null, false);
    if (uVal === null) {
      inspData.innerHTML = '<span class="insp-muted">Outside fetched model domain</span>';
      return;
    }
    var vVal = Engine.bicubicField(windField, windField.fields.v, lat, lon, currentTIdx, null, null, false);
    var zDam = Engine.bicubicField(windField, windField.fields.gh, lat, lon, currentTIdx, null, null, false);
    var mslp = Engine.bicubicField(windField, windField.fields.mslp, lat, lon, currentTIdx, null, null, false);
    var tC = Engine.bicubicField(windField, windField.fields.temp, lat, lon, currentTIdx, null, null, false);
    var tdC = Engine.bicubicField(windField, windField.fields.td, lat, lon, currentTIdx, null, null, false);
    var rhVal = Engine.bicubicField(windField, windField.fields.rh, lat, lon, currentTIdx, 0, 100, true);
    var prcp = Engine.bicubicField(windField, windField.fields.prcp, lat, lon, currentTIdx, 0, null, true);
    var pwat = windField.hasPwat
      ? Engine.bicubicField(windField, windField.fields.pwat, lat, lon, currentTIdx, 0, null, true)
      : null;

    var spdKt = Math.hypot(uVal, vVal) * 1.94384;
    var dirDeg = (Math.atan2(-uVal, -vVal) * RAD2DEG + 360) % 360;
    var uSym = useFahrenheit ? '°F' : '°C';

    inspData.innerHTML =
      '<b>' + windField.ghLevel + ' Z:</b> ' + zDam.toFixed(1) + ' dam &nbsp;|&nbsp; <b>MSLP:</b> ' + mslp.toFixed(1) + ' hPa<br>' +
      '<b>T / Td:</b> ' + cToDisplay(tC).toFixed(1) + uSym + ' / ' + cToDisplay(tdC).toFixed(1) + uSym +
      ' (' + Math.round(rhVal) + '% RH)<br>' +
      '<b>Wind:</b> ' + Math.round(dirDeg) + '° @ ' + Math.round(spdKt) + ' kt' +
      (pwat !== null ? ' &nbsp;|&nbsp; <b>PWAT:</b> ' + pwat.toFixed(1) + ' mm' : '') +
      (prcp >= 0.08 ? '<br><b>Precip Rate:</b> ' + prcp.toFixed(2) + ' mm/hr' : '');
  }

  canvas.addEventListener('mousedown', function (e) {
    var mx = e.clientX, my = e.clientY;
    if (windField) {
      // 1. Check center seed handle
      var ch = project(centerSeed.lat, centerSeed.lon);
      if (Math.hypot(mx - ch[0], my - ch[1]) <= 12) {
        selectParcel(0);
        dragState = { mode: 'center' };
        return;
      }
      // 2. Check individual seed nodes (allows dragging + selecting)
      for (var i = 1; i < seedOffsets.length; i++) {
        var sLL = seedLatLon(i);
        var sp = project(sLL.lat, sLL.lon);
        if (Math.hypot(mx - sp[0], my - sp[1]) <= 9) {
          selectParcel(i);
          dragState = { mode: 'seed', seedIdx: i };
          return;
        }
      }
      // 3. Check active advected green parcel dots at currentTIdx (click to inspect in meteogram!)
      for (var a = 0; a < trajectories.length; a++) {
        var apt = trajectories[a][currentTIdx];
        var ap = project(apt.lat, apt.lon);
        if (Math.hypot(mx - ap[0], my - ap[1]) <= 10) {
          setMeteogramOpen(true);
          selectParcel(a);
          return;
        }
      }
    }
    dragState = {
      mode: 'pan',
      startX: mx,
      startY: my,
      startMercY: mercY(view.lat),
      startLon: view.lon
    };
  });

  window.addEventListener('mousemove', function (e) {
    var ll = unproject(e.clientX, e.clientY);
    updateInspector(ll.lat, ll.lon);

    if (!dragState) return;
    if (dragState.mode === 'pan') {
      view.lon = dragState.startLon - (e.clientX - dragState.startX) / view.scale;
      var nextMercY = dragState.startMercY + (e.clientY - dragState.startY) / view.scale;
      view.lat = Math.max(-75, Math.min(78, invMercY(nextMercY)));
      drawAll();
    } else if (dragState.mode === 'center') {
      centerSeed.lat = ll.lat;
      centerSeed.lon = ll.lon;
      recomputeAllTrajectories();
      drawAll();
    } else if (dragState.mode === 'seed') {
      var cosSeed = Math.max(0.2, Math.cos(centerSeed.lat * DEG2RAD));
      seedOffsets[dragState.seedIdx].dyDeg = ll.lat - centerSeed.lat;
      seedOffsets[dragState.seedIdx].dxDeg = (ll.lon - centerSeed.lon) * cosSeed;
      recomputeAllTrajectories();
      drawAll();
    }
  });

  window.addEventListener('mouseup', function () { dragState = null; });

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    var before = unproject(e.clientX, e.clientY);
    view.scale = Math.max(3.5, Math.min(130, view.scale * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
    var after = unproject(e.clientX, e.clientY);
    view.lon += (before.lon - after.lon);
    view.lat = Math.max(-75, Math.min(78, invMercY(mercY(view.lat) + (mercY(before.lat) - mercY(after.lat)))));
    drawAll();
  }, { passive: false });

  document.getElementById('zoomInBtn').onclick = function () { view.scale = Math.min(130, view.scale * 1.3); drawAll(); };
  document.getElementById('zoomOutBtn').onclick = function () { view.scale = Math.max(3.5, view.scale / 1.3); drawAll(); };

  function resizeCanvas() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    drawAll();
    drawMeteogram();
  }
  window.addEventListener('resize', resizeCanvas);

  // --- 8. UI CONTROLS, 3D/CONVECTION TOGGLES & DATA ORCHESTRATION ---
  var fetchBtn = document.getElementById('fetchBtn');
  var modelSelect = document.getElementById('modelSelect');
  var levelSelect = document.getElementById('levelSelect');
  var timeSlider = document.getElementById('timeSlider');
  var playBtn = document.getElementById('playBtn');
  var nowBtn = document.getElementById('nowBtn');
  var seedTimeBtn = document.getElementById('seedTimeBtn');
  var centerParcelBtn = document.getElementById('centerParcelBtn');
  var toggleMeteoBtn = document.getElementById('toggleMeteoBtn');
  var btnVertical3D = document.getElementById('btnVertical3D');
  var btnConvection = document.getElementById('btnConvection');
  var meteoConvBtn = document.getElementById('meteoConvBtn');
  var runBadge = document.getElementById('runBadge');

  function setMeteogramOpen(openState) {
    meteogramOpen = openState;
    document.getElementById('meteogramPanel').classList.toggle('open', meteogramOpen);
    toggleMeteoBtn.classList.toggle('active', meteogramOpen);
    drawAll();
    if (meteogramOpen) drawMeteogram();
  }

  toggleMeteoBtn.onclick = function () { setMeteogramOpen(!meteogramOpen); };
  document.getElementById('closeMeteoBtn').onclick = function () { setMeteogramOpen(false); };

  parcelSelectEl.onchange = function (e) {
    selectParcel(parseInt(e.target.value, 10) || 0);
  };

  document.getElementById('meteoModeSelect').onchange = function (e) {
    meteoTrack2Mode = e.target.value;
    drawMeteogram();
  };

  document.getElementById('meteoCenterMode').onchange = function (e) {
    meteoCenterMode = e.target.value;
    drawMeteogram();
  };

  document.querySelectorAll('#meteoWinGroup .mini-chip').forEach(function (btn) {
    btn.onclick = function () {
      meteoSpanHrs = parseInt(btn.getAttribute('data-hrs'), 10) || 72;
      document.querySelectorAll('#meteoWinGroup .mini-chip').forEach(function (b) {
        b.classList.remove('active');
      });
      btn.classList.add('active');
      drawMeteogram();
    };
  });

  function syncConvectionUI() {
    var active = enableConvection && enableVertical3D;
    btnConvection.textContent = 'Convection: ' + (active ? 'ON' : 'OFF');
    btnConvection.classList.toggle('conv-on', active);
    meteoConvBtn.textContent = '⚡ Conv: ' + (active ? 'ON' : 'OFF');
    meteoConvBtn.classList.toggle('conv-on', active);
  }

  function toggleConvectionMode() {
    if (!enableVertical3D) {
      enableVertical3D = true;
      btnVertical3D.textContent = '3D Vertical: ON';
      btnVertical3D.classList.add('layer-on');
    }
    enableConvection = !enableConvection;
    syncConvectionUI();
    recomputeAllTrajectories();
    drawAll();
  }

  btnConvection.onclick = toggleConvectionMode;
  meteoConvBtn.onclick = toggleConvectionMode;

  btnVertical3D.onclick = function () {
    enableVertical3D = !enableVertical3D;
    btnVertical3D.textContent = '3D Vertical: ' + (enableVertical3D ? 'ON' : 'ISO');
    btnVertical3D.classList.toggle('layer-on', enableVertical3D);
    syncConvectionUI();
    recomputeAllTrajectories();
    drawAll();
  };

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
    drawMeteogram();
  }

  var shadedBtns = document.querySelectorAll('#shadedChips .chip');
  shadedBtns.forEach(function (btn) {
    btn.onclick = function () {
      var fld = btn.getAttribute('data-field');
      if (fld === 'pwat' && windField && !windField.hasPwat) {
        statusBox.innerHTML = '<span style="color:#fbbf24;">PWAT unavailable in current snapshot — click Sync Latest GFS Run.</span>';
        return;
      }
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
    drawMeteogram();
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

  centerParcelBtn.onclick = function () { placeParcelAtMapCenter(); };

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

  async function loadModel(keepExistingAnchor, forceRefresh) {
    var modelId = modelSelect.value;
    var level = levelSelect.value;

    fetchBtn.disabled = true;
    if (!windField) {
      timeReadout.textContent = 'Loading ' + modelId.toUpperCase() + ' 3D Column...';
    }
    statusBox.innerHTML = 'Syncing <b>' + modelId.toUpperCase() + ' ' + level + '</b> &amp; 3D atmospheric column...';

    try {
      var d = await Engine.fetchModelDomain(
        { modelId: modelId, level: level, forceRefresh: !!forceRefresh },
        log,
        function (done, total) {
          timeReadout.textContent = 'Live 3D Fallback (' + done + '/' + total + ' batches)...';
        }
      );

      windField = d;
      cachedRasterKey = '';

      if (!keepExistingAnchor) {
        centerSeed = { lat: 36.5, lon: -100.0 };
        anchorTIdx = d.nowIdx;
        currentTIdx = d.nowIdx;
        initCircularOffsets(defaultCircleRadiusDeg());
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
      centerParcelBtn.disabled = false;
      toggleMeteoBtn.disabled = false;

      var shortRun = (d.cycleTag || '').slice(5);
      var tagMap = {
        'pages-cache': 'Pages 3D CDN',
        'local-cache': 'Browser Cache',
        'live-fallback': 'Live 3D Fallback'
      };
      var badgeTag = tagMap[d.sourceType] || '3D Cached';
      runBadge.textContent = 'Run: ' + (shortRun || '--') + ' (' + badgeTag + ')';

      renderColorbar();
      setMeteogramOpen(meteogramOpen);
      recomputeAllTrajectories();
      updateTimelineUI(currentTIdx);

      statusBox.innerHTML = 'Loaded <b>' + d.modelName + ' 3D Column</b> (' + level + ' seed) — Click any parcel dot or toggle <b>⚡ Convection</b>!';
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      log('Load warning: ' + msg, 'log-err');
      logBox.classList.add('open');
      statusBox.innerHTML = '<span style="color:#f87171;">' + msg + '</span>';
      if (!windField) {
        timeReadout.textContent = 'Awaiting GFS Snapshot — See Logs';
      }
    } finally {
      fetchBtn.disabled = false;
    }
  }

  fetchBtn.onclick = function () { loadModel(true, true); };
  levelSelect.onchange = function () { loadModel(true, false); };
  modelSelect.onchange = function () { loadModel(true, false); };

  window.ModelTracersApp = {
    getSelectedParcelIndex: function () { return selectedParcelIdx; },
    getParcelMeteogram: function () { return activeMeteogram; }
  };

  // Boot sequence
  resizeCanvas();
  renderColorbar();
  syncConvectionUI();
  Engine.loadNaturalEarthBasemap(log).then(function (compiled) {
    if (compiled && compiled.coast && compiled.coast.length) {
      mapData = compiled;
      drawAll();
    }
  });
  loadModel(false, false);
})();
