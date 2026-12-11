/**
 * Model Tracers — Multi-Model (NOAA GFS & ECMWF IFS) 8-Level Synoptic & Trajectory Lab,
 * PWAT Default, 10m Auto-MSLP Overlay, R-Key Cursor Reset, Top-Right Meteogram Resize,
 * 6-Point 2D Parcel Toggle, Up/Down Ascent Arrows & Auto GUI Scaling
 */
(function () {
  'use strict';

  var Engine = window.TracerEngine;
  var errorBanner = document.getElementById('errorBanner');
  var timeReadout = document.getElementById('timeReadout');

  function log(msg, cls) {
    if (cls === 'log-err') console.warn('[Model Tracers]', msg);
    else console.info('[Model Tracers]', msg);
  }

  function showError(msg) {
    if (!errorBanner) return;
    if (!msg) {
      errorBanner.textContent = '';
      errorBanner.classList.remove('visible');
    } else {
      errorBanner.textContent = msg;
      errorBanner.classList.add('visible');
    }
  }

  window.addEventListener('error', function (e) {
    console.error('[Model Tracers Error]', e.message);
  });

  function getUiRemPx() {
    var fs = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
    return (fs && isFinite(fs)) ? fs : 12.5;
  }

  // --- 1. MST (UTC-7), WEEKDAY & INITIALIZATION TIME FORMATTERS ---
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MST_OFFSET_SEC = -7 * 3600;

  function pad2(n) { return n < 10 ? ('0' + n) : String(n); }

  function formatInitBanner(cycleTag) {
    // Converts "2026-12-11T00Z" -> "Initialized 12/11 at 00Z"
    if (!cycleTag) return 'Initialized --';
    var m = String(cycleTag).match(/^\d{4}-(\d{2})-(\d{2})T(\d{2})Z$/);
    if (m) {
      return 'Initialized ' + parseInt(m[1], 10) + '/' + parseInt(m[2], 10) + ' at ' + m[3] + 'Z';
    }
    return 'Initialized ' + cycleTag;
  }

  function formatMstAndUtcFull(unixSec) {
    var dMst = new Date((unixSec + MST_OFFSET_SEC) * 1000);
    var dUtc = new Date(unixSec * 1000);
    var wk = WEEKDAYS[dMst.getUTCDay()];
    var mo = MONTHS[dMst.getUTCMonth()];
    var day = dMst.getUTCDate();
    var hr24 = dMst.getUTCHours();
    var min = pad2(dMst.getUTCMinutes());
    var ampm = hr24 >= 12 ? 'PM' : 'AM';
    var hr12 = hr24 % 12;
    if (hr12 === 0) hr12 = 12;
    var utcHr = pad2(dUtc.getUTCHours()) + 'Z';
    return wk + ', ' + mo + ' ' + day + ' · ' + hr12 + ':' + min + ' ' + ampm + ' MST (' + utcHr + ')';
  }

  function formatMstAxisTick(unixSec, includeHour) {
    var dMst = new Date((unixSec + MST_OFFSET_SEC) * 1000);
    var wk = WEEKDAYS[dMst.getUTCDay()];
    var mo = dMst.getUTCMonth() + 1;
    var day = dMst.getUTCDate();
    if (!includeHour) return wk + ' ' + mo + '/' + day;
    var hr24 = dMst.getUTCHours();
    var ampm = hr24 >= 12 ? 'p' : 'a';
    var hr12 = hr24 % 12;
    if (hr12 === 0) hr12 = 12;
    return wk + ' ' + hr12 + ampm;
  }

  // --- 2. INFORMATIONAL "i" BUBBLE POPOVER SYSTEM ---
  var infoTooltip = document.getElementById('infoTooltip');
  var pinnedInfoIcon = null;

  function positionInfoTooltip(anchorEl) {
    if (!anchorEl) return;
    var text = anchorEl.getAttribute('data-tip');
    if (!text) return;

    infoTooltip.textContent = text;
    infoTooltip.classList.add('visible');
    infoTooltip.setAttribute('aria-hidden', 'false');

    var r = anchorEl.getBoundingClientRect();
    var tw = infoTooltip.offsetWidth || 260;
    var th = infoTooltip.offsetHeight || 72;

    var left = r.right + 10;
    var top = r.top - 6;

    if (left + tw > window.innerWidth - 12) {
      left = Math.max(12, r.left - tw - 10);
    }
    if (left < 12) left = 12;
    if (top + th > window.innerHeight - 12) {
      top = Math.max(12, window.innerHeight - th - 12);
    }
    if (top < 12) top = 12;

    infoTooltip.style.left = Math.round(left) + 'px';
    infoTooltip.style.top = Math.round(top) + 'px';
  }

  function hideInfoTooltip() {
    infoTooltip.classList.remove('visible');
    infoTooltip.setAttribute('aria-hidden', 'true');
  }

  document.querySelectorAll('.info-icon').forEach(function (icon) {
    icon.addEventListener('mouseenter', function () {
      if (!pinnedInfoIcon) positionInfoTooltip(icon);
    });
    icon.addEventListener('mouseleave', function () {
      if (pinnedInfoIcon !== icon) hideInfoTooltip();
    });
    icon.addEventListener('focus', function () {
      positionInfoTooltip(icon);
    });
    icon.addEventListener('blur', function () {
      if (pinnedInfoIcon !== icon) hideInfoTooltip();
    });
    icon.addEventListener('mousedown', function (e) {
      e.stopPropagation();
    });
    icon.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (pinnedInfoIcon === icon) {
        pinnedInfoIcon = null;
        hideInfoTooltip();
      } else {
        pinnedInfoIcon = icon;
        positionInfoTooltip(icon);
      }
    });
    icon.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        icon.click();
      }
    });
  });

  document.addEventListener('mousedown', function (e) {
    if (pinnedInfoIcon && !e.target.closest('.info-icon')) {
      pinnedInfoIcon = null;
      hideInfoTooltip();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && pinnedInfoIcon) {
      pinnedInfoIcon = null;
      hideInfoTooltip();
    }
  });

  // --- 3. TRUE WEB MERCATOR PROJECTION (EPSG:3857) ---
  var canvas = document.getElementById('mapCanvas');
  var ctx = canvas.getContext('2d');
  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  var view = { lat: 34.5, lon: -108.0, scale: 9.8 };
  var lastCursorLL = null;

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
    { n: 'Flagstaff', lat: 35.20, lon: -111.65, minS: 9 }, { n: 'Phoenix', lat: 33.45, lon: -112.07, minS: 8 },
    { n: 'Tucson', lat: 32.22, lon: -110.97, minS: 14 }, { n: 'Las Vegas', lat: 36.17, lon: -115.14, minS: 12 },
    { n: 'Salt Lake City', lat: 40.76, lon: -111.89, minS: 9 }, { n: 'Albuquerque', lat: 35.08, lon: -106.65, minS: 11 },
    { n: 'El Paso', lat: 31.76, lon: -106.49, minS: 16 }, { n: 'Denver', lat: 39.74, lon: -104.99, minS: 7 },
    { n: 'Boise', lat: 43.62, lon: -116.20, minS: 13 }, { n: 'Billings', lat: 45.78, lon: -108.50, minS: 14 },
    { n: 'Seattle', lat: 47.61, lon: -122.33, minS: 7 }, { n: 'Portland', lat: 45.52, lon: -122.68, minS: 13 },
    { n: 'San Francisco', lat: 37.77, lon: -122.42, minS: 8 }, { n: 'Los Angeles', lat: 34.05, lon: -118.24, minS: 7 },
    { n: 'San Diego', lat: 32.72, lon: -117.16, minS: 15 }, { n: 'Rapid City', lat: 44.08, lon: -103.23, minS: 15 },
    { n: 'Omaha', lat: 41.26, lon: -95.93, minS: 14 }, { n: 'Kansas City', lat: 39.10, lon: -94.58, minS: 11 },
    { n: 'Oklahoma City', lat: 35.47, lon: -97.52, minS: 13 }, { n: 'Amarillo', lat: 35.22, lon: -101.83, minS: 17 },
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

  // --- 4. METEOROLOGICAL COLOR SCALES & STATE DEFAULTS ---
  var useFahrenheit = true;
  var activeShadedField = 'pwat'; // Default to PWAT
  var showHeightContours = true;
  var showMslpContours = false;
  var showWindBarbs = true;
  var showPaths = false;
  var showParcelRing = true;

  var enableVertical3D = false;
  var enableConvection = false;
  var omegaSourceMode = 'model';
  var meteogramOpen = false;
  var prevSelectedLevel = '700hPa';

  var meteoSpanHrs = 48;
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

  // --- 5. SIMPLIFIED 6-POINT 2D PARCEL (+50% DEFAULT RADIUS) ---
  var RING_COUNT = 6;
  var windField = null;
  var currentTIdx = 168;
  var anchorTIdx = 168;
  var playTimer = null;

  var centerSeed = { lat: 35.2, lon: -111.65 };
  var seedOffsets = [];
  var trajectories = [];
  var baselineNoConvTraj = null;
  var activeMeteogram = null;

  function defaultCircleRadiusDeg() { return 1.45; } // ~50% larger default parcel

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
  initCircularOffsets(defaultCircleRadiusDeg());

  function seedLatLon(idx) {
    var off = seedOffsets[idx];
    var cosLat = Math.max(0.2, Math.cos(centerSeed.lat * DEG2RAD));
    return {
      lat: centerSeed.lat + off.dyDeg,
      lon: centerSeed.lon + off.dxDeg / cosLat
    };
  }

  function snapshotActiveParcelShapeAtCurrentT() {
    if (!trajectories.length) return;
    var cPt = trajectories[0][currentTIdx];
    centerSeed.lat = cPt.lat;
    centerSeed.lon = cPt.lon;
    var cosLat = Math.max(0.2, Math.cos(centerSeed.lat * DEG2RAD));
    seedOffsets[0] = { dyDeg: 0, dxDeg: 0 };
    if (showParcelRing && trajectories.length > RING_COUNT) {
      for (var i = 1; i <= RING_COUNT; i++) {
        var pt = trajectories[i][currentTIdx];
        seedOffsets[i] = {
          dyDeg: pt.lat - centerSeed.lat,
          dxDeg: (pt.lon - centerSeed.lon) * cosLat
        };
      }
    }
    anchorTIdx = currentTIdx;
  }

  function refreshActiveMeteogram() {
    if (!windField || !trajectories.length || !meteogramOpen) {
      if (!meteogramOpen) activeMeteogram = null;
      return;
    }
    if (enableConvection && enableVertical3D) {
      baselineNoConvTraj = Engine.computeSingleTrajectory(
        windField, centerSeed.lat, centerSeed.lon, anchorTIdx,
        { enable3D: true, enableConvection: false, omegaSource: omegaSourceMode }
      );
    } else {
      baselineNoConvTraj = null;
    }
    activeMeteogram = Engine.extractParcelMeteogram(
      windField, trajectories[0], anchorTIdx, baselineNoConvTraj, omegaSourceMode
    );
    drawMeteogram();
  }

  function recomputeAllTrajectories() {
    if (!windField) return;
    var physOpts = {
      enable3D: enableVertical3D,
      enableConvection: enableConvection,
      omegaSource: omegaSourceMode
    };
    var count = showParcelRing ? seedOffsets.length : 1;
    var out = new Array(count);
    for (var idx = 0; idx < count; idx++) {
      var ll = seedLatLon(idx);
      out[idx] = Engine.computeSingleTrajectory(windField, ll.lat, ll.lon, anchorTIdx, physOpts);
    }
    trajectories = out;
    if (meteogramOpen) refreshActiveMeteogram();
  }

  function resetParcelAt(targetLat, targetLon) {
    if (!windField) return;
    var rDeg = defaultCircleRadiusDeg();
    var padLat = Math.max(rDeg * 1.05, windField.dLat * 0.35);
    var padLon = Math.max(rDeg * 1.25, windField.dLon * 0.35);

    centerSeed.lat = Math.max(windField.minLat + padLat, Math.min(windField.maxLat - padLat, targetLat));
    centerSeed.lon = Math.max(windField.minLon + padLon, Math.min(windField.maxLon - padLon, targetLon));
    anchorTIdx = currentTIdx;

    initCircularOffsets(rDeg);
    recomputeAllTrajectories();
    updateTimelineUI(currentTIdx);
  }

  function resetParcelToMapCenter() {
    resetParcelAt(view.lat, view.lon);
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
      var alpha = Math.max(190, rgba[4]);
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

  // --- 6. DOMAIN-CLIPPED MARCHING SQUARES CONTOUR ENGINE ---
  var MS_EDGES = [
    [],               // 0
    [[3, 0]],         // 1
    [[0, 1]],         // 2
    [[3, 1]],         // 3
    [[1, 2]],         // 4
    [[3, 2], [0, 1]], // 5
    [[0, 2]],         // 6
    [[3, 2]],         // 7
    [[2, 3]],         // 8
    [[0, 2]],         // 9
    [[3, 0], [1, 2]], // 10
    [[1, 2]],         // 11
    [[3, 1]],         // 12
    [[0, 1]],         // 13
    [[3, 0]],         // 14
    []                // 15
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
    var lblPx = Math.round(getUiRemPx() * 0.85);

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
      ctx.lineWidth = isHighlight ? 2.4 : (isMajor ? styleOpts.majorWidth : styleOpts.minorWidth);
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
        ctx.font = 'bold ' + lblPx + 'px sans-serif';
        var tw = ctx.measureText(txt).width + 7;
        var th = lblPx + 4;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (var li = 0; li < lvlLabels.length; li++) {
          var lp = lvlLabels[li];
          ctx.fillStyle = 'rgba(10, 17, 30, 0.88)';
          ctx.fillRect(lp[0] - tw * 0.5, lp[1] - th * 0.5, tw, th);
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
      var maxTan = segLen * 0.42;

      var t1x = (p2[0] - p0[0]) / 5.2, t1y = (p2[1] - p0[1]) / 5.2;
      var d1 = Math.hypot(t1x, t1y);
      if (d1 > maxTan && d1 > 1e-5) { t1x *= maxTan / d1; t1y *= maxTan / d1; }

      var t2x = (p3[0] - p1[0]) / 5.2, t2y = (p3[1] - p1[1]) / 5.2;
      var d2 = Math.hypot(t2x, t2y);
      if (d2 > maxTan && d2 > 1e-5) { t2x *= maxTan / d2; t2y *= maxTan / d2; }

      ctx.bezierCurveTo(p1[0] + t1x, p1[1] + t1y, p2[0] - t2x, p2[1] - t2y, p2[0], p2[1]);
    }
    ctx.closePath();
  }

  // --- 7. MOVABLE & RESIZABLE METEOGRAM (TOP-RIGHT CORNER + ALL EDGES) ---
  var meteogramPanel = document.getElementById('meteogramPanel');
  var meteoDragBar = document.getElementById('meteoDragBar');
  var meteoModeSelect = document.getElementById('meteoModeSelect');
  var meteoZoomBadge = document.getElementById('meteoZoomBadge');
  var meteoCanvas = document.getElementById('meteoCanvas');
  var mCtx = meteoCanvas.getContext('2d');
  var meteoReadoutEl = document.getElementById('meteoReadout');
  var meteoChartBox = { x0: 54, x1: 780, tMin: 0, tMax: 335 };
  var meteoGeomInitialized = false;
  var meteoWinAction = null;

  function getMeteoMinSize() {
    var rem = getUiRemPx();
    return { w: Math.round(rem * 31), h: Math.round(rem * 16.5) };
  }

  function updateZoomBadgeText() {
    if (!meteoZoomBadge) return;
    var spanTxt = meteoSpanHrs >= 330 ? 'Full 14d' : ('±' + meteoSpanHrs + 'h');
    meteoZoomBadge.textContent = spanTxt + ' · Scroll to zoom';
  }
  updateZoomBadgeText();

  function applyMeteoBounds(left, top, width, height) {
    var mins = getMeteoMinSize();
    var maxW = Math.max(mins.w, window.innerWidth - 16);
    var maxH = Math.max(mins.h, window.innerHeight - 16);
    var w = Math.max(mins.w, Math.min(maxW, width));
    var h = Math.max(mins.h, Math.min(maxH, height));
    var l = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    var t = Math.max(8, Math.min(window.innerHeight - h - 8, top));

    meteogramPanel.style.width = Math.round(w) + 'px';
    meteogramPanel.style.height = Math.round(h) + 'px';
    meteogramPanel.style.left = Math.round(l) + 'px';
    meteogramPanel.style.top = Math.round(t) + 'px';
  }

  function ensureMeteoWindowGeometry() {
    var rem = getUiRemPx();
    if (!meteoGeomInitialized) {
      var panelRightEdge = Math.round(rem * 25.4);
      var availRightW = window.innerWidth - panelRightEdge - 18;
      var targetW = Math.round(rem * 54);
      var initW = availRightW >= rem * 32 ? Math.min(targetW, availRightW) : Math.min(targetW, window.innerWidth - 24);
      var initH = Math.round(rem * 21.5);
      var initLeft = window.innerWidth >= 1040
        ? Math.max(panelRightEdge, Math.round(panelRightEdge + (window.innerWidth - panelRightEdge - initW) * 0.5))
        : Math.round((window.innerWidth - initW) * 0.5);
      var timelineClearance = Math.round(rem * 8.2);
      var initTop = Math.max(12, window.innerHeight - initH - timelineClearance);
      applyMeteoBounds(initLeft, initTop, initW, initH);
      meteoGeomInitialized = true;
    } else {
      var r = meteogramPanel.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        applyMeteoBounds(r.left, r.top, r.width, r.height);
      }
    }
  }

  meteoDragBar.addEventListener('mousedown', function (e) {
    if (e.target.closest('button, select, input, .info-icon, .meteo-resize-handle')) return;
    e.preventDefault();
    e.stopPropagation();
    var r = meteogramPanel.getBoundingClientRect();
    meteoWinAction = {
      type: 'move',
      startX: e.clientX,
      startY: e.clientY,
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height
    };
  });

  document.querySelectorAll('.meteo-resize-handle').forEach(function (handle) {
    handle.addEventListener('mousedown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var r = meteogramPanel.getBoundingClientRect();
      meteoWinAction = {
        type: 'resize',
        dir: handle.getAttribute('data-dir') || 'ne',
        startX: e.clientX,
        startY: e.clientY,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height
      };
    });
  });

  function getMeteoTimeBounds() {
    if (!windField) return { tStart: 0, tEnd: 335 };
    var numT = windField.times.length;
    if (meteoSpanHrs >= 330) return { tStart: 0, tEnd: numT - 1 };

    var half = meteoSpanHrs;
    var tStart = Math.max(0, anchorTIdx - half);
    var tEnd = Math.min(numT - 1, anchorTIdx + half);

    if (tEnd - tStart < Math.min(numT - 1, half * 2)) {
      if (tStart === 0) tEnd = Math.min(numT - 1, half * 2);
      else if (tEnd === numT - 1) tStart = Math.max(0, numT - 1 - half * 2);
    }
    return { tStart: tStart, tEnd: Math.max(tStart + 4, tEnd) };
  }

  function degToCompass(deg) {
    var dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  }

  function updateMeteoReadout(tIdx) {
    if (!activeMeteogram || !windField) return;
    var s = activeMeteogram.series;
    var idx = Math.max(0, Math.min(windField.times.length - 1, tIdx));
    if (activeMeteogram.clipped[idx] || isNaN(s.pHpa[idx])) {
      meteoReadoutEl.innerHTML = '<span style="color:#f87171; font-weight:700;">Parcel exited model domain bounds at this timestamp.</span>';
      return;
    }

    var mstFull = formatMstAndUtcFull(windField.times[idx]);
    var relH = activeMeteogram.relHours[idx];
    var relStr = (relH >= 0 ? '+' : '') + Math.round(relH) + 'h';
    var uSym = useFahrenheit ? '°F' : '°C';
    var ascVal = s.ascentHpaHr[idx] || 0;
    var ascArrow = Math.abs(ascVal) < 0.8 ? '·' : (ascVal > 0 ? '↑' : '↓');
    var ascSign = ascVal >= 0 ? '+' : '';
    var convTag = activeMeteogram.convecting[idx] ? ' &nbsp;<b style="color:#fb923c;">⚡ CONV</b>' : '';

    meteoReadoutEl.innerHTML =
      '<b style="color:#38bdf8;">' + mstFull + '</b> [' + relStr + '] &nbsp;|&nbsp; ' +
      '<b>' + Math.round(s.pHpa[idx]) + ' hPa</b> (' + s.zKm[idx].toFixed(1) + ' km) &nbsp;|&nbsp; ' +
      '<b>T/Td:</b> ' + cToDisplay(s.temp[idx]).toFixed(1) + '/' + cToDisplay(s.td[idx]).toFixed(1) + uSym +
      ' (' + Math.round(s.rh[idx]) + '% RH) &nbsp;|&nbsp; ' +
      '<b>−ω:</b> ' + ascArrow + ascSign + ascVal.toFixed(1) + ' hPa/h &nbsp;|&nbsp; ' +
      '<b>Wind:</b> ' + degToCompass(s.wdirDeg[idx]) + ' ' + Math.round(s.wspdKt[idx]) + ' kt' + convTag;
  }

  function drawCrispPrecipBars(s, tStart, tEnd, tToX, plotW, tSpan, y2Bot, h2) {
    var rawStepPx = plotW / tSpan;
    var barW = Math.max(2.6, Math.min(14, rawStepPx * 0.78));

    for (var tpr = tStart; tpr <= tEnd; tpr++) {
      var pr = s.prcp[tpr];
      if (!pr || isNaN(pr) || pr < 0.08) continue;
      var normH = Math.min(1.0, Math.sqrt(pr / 10.0));
      var bh = Math.max(3.5, normH * (h2 * 0.78));
      var bx = Math.round(tToX(tpr) - barW * 0.5) + 0.5;
      var by = Math.round(y2Bot - bh) + 0.5;
      var bw = Math.max(2, Math.round(barW));
      var bHeight = Math.max(3, Math.round(y2Bot - by));

      var isSnow = !isNaN(s.temp[tpr]) && s.temp[tpr] <= 0;
      mCtx.fillStyle = isSnow ? 'rgba(56, 189, 248, 0.68)' : 'rgba(34, 197, 94, 0.66)';
      mCtx.strokeStyle = isSnow ? '#7dd3fc' : '#4ade80';
      mCtx.lineWidth = 1.0;
      mCtx.fillRect(bx, by, bw, bHeight);
      mCtx.strokeRect(bx, by, bw, bHeight);
    }
  }

  function drawVerticalMotionArrows(s, clippedArr, tStart, tEnd, tToX, plotW, tSpan, yZero, maxHalfH, maxAbsAsc) {
    var minSpacingPx = 13;
    var rawStepPx = plotW / tSpan;
    var stride = Math.max(1, Math.ceil(minSpacingPx / Math.max(0.5, rawStepPx)));

    for (var t = tStart; t <= tEnd; t += stride) {
      if (clippedArr[t] || isNaN(s.ascentHpaHr[t])) continue;
      var val = s.ascentHpaHr[t];
      var cx = tToX(t);

      if (Math.abs(val) < 0.7) {
        mCtx.beginPath();
        mCtx.arc(cx, yZero, 1.6, 0, Math.PI * 2);
        mCtx.fillStyle = 'rgba(148, 163, 184, 0.65)';
        mCtx.fill();
        continue;
      }

      var isUp = val > 0;
      var frac = Math.min(1.0, Math.abs(val) / maxAbsAsc);
      var len = Math.max(6, frac * (maxHalfH - 4));
      var tipY = isUp ? (yZero - len) : (yZero + len);
      var headLen = Math.min(6.2, Math.max(3.6, len * 0.36));
      var headHalfW = headLen * 0.68;

      var color = isUp ? '#34d399' : '#fb923c';
      mCtx.strokeStyle = color;
      mCtx.fillStyle = color;
      mCtx.lineWidth = 2.0;

      var stemEnd = isUp ? (tipY + headLen * 0.7) : (tipY - headLen * 0.7);
      mCtx.beginPath();
      mCtx.moveTo(cx, yZero);
      mCtx.lineTo(cx, stemEnd);
      mCtx.stroke();

      mCtx.beginPath();
      mCtx.moveTo(cx, tipY);
      if (isUp) {
        mCtx.lineTo(cx - headHalfW, tipY + headLen);
        mCtx.lineTo(cx + headHalfW, tipY + headLen);
      } else {
        mCtx.lineTo(cx - headHalfW, tipY - headLen);
        mCtx.lineTo(cx + headHalfW, tipY - headLen);
      }
      mCtx.closePath();
      mCtx.fill();
    }
  }

  function drawMeteogram() {
    if (!meteogramOpen || !activeMeteogram || !windField) return;

    var rem = getUiRemPx();
    var fAxis = Math.round(rem * 0.84);
    var fTitle = Math.round(rem * 0.88);
    var fTag = Math.round(rem * 0.76);

    var rect = meteoCanvas.getBoundingClientRect();
    var cssW = Math.max(340, Math.round(rect.width || 760));
    var cssH = Math.max(150, Math.round(rect.height || 230));
    var dpr = Math.min(2, window.devicePixelRatio || 1);

    if (meteoCanvas.width !== Math.round(cssW * dpr) || meteoCanvas.height !== Math.round(cssH * dpr)) {
      meteoCanvas.width = Math.round(cssW * dpr);
      meteoCanvas.height = Math.round(cssH * dpr);
    }

    mCtx.save();
    mCtx.scale(dpr, dpr);
    mCtx.fillStyle = '#060d1a';
    mCtx.fillRect(0, 0, cssW, cssH);

    var padL = Math.round(rem * 4.1);
    var padR = Math.round(rem * 4.1);
    var padT = Math.round(rem * 1.0);
    var padB = Math.round(rem * 1.9);
    var gapMid = Math.round(rem * 1.45);

    var plotW = cssW - padL - padR;
    var availH = Math.max(90, cssH - padT - padB - gapMid);
    var h1 = Math.round(availH * 0.50);
    var h2 = availH - h1;
    var y1Top = padT, y1Bot = y1Top + h1;
    var y2Top = y1Bot + gapMid, y2Bot = y2Top + h2;

    var bounds = getMeteoTimeBounds();
    var tStart = bounds.tStart, tEnd = bounds.tEnd;
    var tSpan = Math.max(1, tEnd - tStart);
    meteoChartBox = { x0: padL, x1: padL + plotW, tMin: tStart, tMax: tEnd };

    function tToX(t) { return padL + ((t - tStart) / tSpan) * plotW; }

    var lnPBot = Math.log(1025), lnPTop = Math.log(220);
    function pToY1(pHpa) {
      var p = Math.max(220, Math.min(1025, pHpa));
      return y1Bot - ((lnPBot - Math.log(p)) / (lnPBot - lnPTop)) * h1;
    }

    var s = activeMeteogram.series;

    mCtx.fillStyle = '#0b1629';
    mCtx.fillRect(padL, y1Top, plotW, h1);
    mCtx.fillRect(padL, y2Top, plotW, h2);

    // --- TRACK 1: PARCEL PRESSURE, 1x SURFACE TERRAIN & 0°C FREEZING LEVEL ---
    var pLevels = h1 >= 105 ? [1000, 850, 700, 500, 350, 250] : [1000, 700, 500, 250];
    var zApprox = { 1000: '0.1 km', 850: '1.5 km', 700: '3.0 km', 500: '5.6 km', 350: '8.1 km', 250: '10.4 km' };
    mCtx.font = 'bold ' + fAxis + 'px sans-serif';
    mCtx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
    mCtx.lineWidth = 1;

    pLevels.forEach(function (pl) {
      var py = pToY1(pl);
      mCtx.beginPath(); mCtx.moveTo(padL, py); mCtx.lineTo(padL + plotW, py); mCtx.stroke();
      mCtx.fillStyle = '#e2e8f0';
      mCtx.textAlign = 'right';
      mCtx.fillText(String(pl), padL - 6, py + 3.5);
      mCtx.textAlign = 'left';
      mCtx.fillStyle = '#cbd5e1';
      mCtx.fillText(zApprox[pl], padL + plotW + 6, py + 3.5);
    });

    mCtx.save();
    mCtx.beginPath();
    mCtx.rect(padL, y1Top, plotW, h1);
    mCtx.clip();

    mCtx.beginPath();
    var startedTerr = false;
    var lastTerrX = padL;
    for (var ts = tStart; ts <= tEnd; ts++) {
      if (isNaN(s.pSurfHpa[ts])) continue;
      var sx = tToX(ts), sy = pToY1(s.pSurfHpa[ts]);
      if (!startedTerr) {
        mCtx.moveTo(sx, y1Bot);
        mCtx.lineTo(sx, sy);
        startedTerr = true;
      } else {
        mCtx.lineTo(sx, sy);
      }
      lastTerrX = sx;
    }
    if (startedTerr) {
      mCtx.lineTo(lastTerrX, y1Bot);
      mCtx.closePath();
      mCtx.fillStyle = 'rgba(100, 116, 139, 0.44)';
      mCtx.fill();

      mCtx.beginPath();
      var ridgeStarted = false;
      for (var trs = tStart; trs <= tEnd; trs++) {
        if (isNaN(s.pSurfHpa[trs])) continue;
        var rx = tToX(trs), ry = pToY1(s.pSurfHpa[trs]);
        if (!ridgeStarted) { mCtx.moveTo(rx, ry); ridgeStarted = true; }
        else mCtx.lineTo(rx, ry);
      }
      mCtx.strokeStyle = '#94a3b8';
      mCtx.lineWidth = 1.7;
      mCtx.stroke();
    }

    mCtx.beginPath();
    var fzDown = false;
    for (var tfz = tStart; tfz <= tEnd; tfz++) {
      var pfz = s.freezePHpa[tfz];
      if (isNaN(pfz) || activeMeteogram.clipped[tfz]) { fzDown = false; continue; }
      var fxz = tToX(tfz), fyz = pToY1(pfz);
      if (!fzDown) { mCtx.moveTo(fxz, fyz); fzDown = true; }
      else mCtx.lineTo(fxz, fyz);
    }
    mCtx.strokeStyle = '#22d3ee';
    mCtx.lineWidth = 1.9;
    mCtx.setLineDash([6, 4]);
    mCtx.stroke();
    mCtx.setLineDash([]);

    if (s.pNoConvHpa) {
      mCtx.strokeStyle = 'rgba(203, 213, 225, 0.72)';
      mCtx.lineWidth = 1.8;
      mCtx.setLineDash([4, 4]);
      mCtx.beginPath();
      var baseDown = false;
      for (var tb = tStart; tb <= tEnd; tb++) {
        var pb = s.pNoConvHpa[tb];
        if (isNaN(pb)) { baseDown = false; continue; }
        var bx = tToX(tb), by = pToY1(pb);
        if (!baseDown) { mCtx.moveTo(bx, by); baseDown = true; }
        else mCtx.lineTo(bx, by);
      }
      mCtx.stroke();
      mCtx.setLineDash([]);
    }

    mCtx.lineWidth = 2.8;
    mCtx.strokeStyle = '#facc15';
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

    if (s.pNoConvHpa) {
      mCtx.strokeStyle = '#fb923c';
      mCtx.lineWidth = 3.4;
      mCtx.beginPath();
      for (var tc2 = Math.max(tStart, 1); tc2 <= tEnd; tc2++) {
        if (activeMeteogram.convecting[tc2] && !isNaN(s.pHpa[tc2]) && !isNaN(s.pHpa[tc2 - 1])) {
          mCtx.moveTo(tToX(tc2 - 1), pToY1(s.pHpa[tc2 - 1]));
          mCtx.lineTo(tToX(tc2), pToY1(s.pHpa[tc2]));
        }
      }
      mCtx.stroke();
    }
    mCtx.restore();

    var srcBadge = activeMeteogram.omegaSourceActive === 'model' ? 'NWP ω' : 'O\'Brien ω';
    mCtx.font = 'bold ' + fTitle + 'px sans-serif';
    var l1A = 'Parcel Pressure (' + srcBadge + ')   ';
    var l1B = '0°C Level (dashed)   ';
    var l1C = s.pNoConvHpa ? 'No-Conv (grey dash)' : 'Terrain';
    var box1W = mCtx.measureText(l1A + l1B + l1C).width + 14;
    var boxH = Math.round(fTitle * 1.48);
    mCtx.fillStyle = 'rgba(6, 13, 26, 0.84)';
    mCtx.fillRect(padL + 6, y1Top + 4, box1W, boxH);
    mCtx.textAlign = 'left';
    var ty1 = y1Top + 4 + Math.round(boxH * 0.74);
    mCtx.fillStyle = '#facc15';
    mCtx.fillText(l1A, padL + 12, ty1);
    var off1A = mCtx.measureText(l1A).width;
    mCtx.fillStyle = '#22d3ee';
    mCtx.fillText(l1B, padL + 12 + off1A, ty1);
    var off1B = mCtx.measureText(l1B).width;
    mCtx.fillStyle = '#cbd5e1';
    mCtx.fillText(l1C, padL + 12 + off1A + off1B, ty1);

    // --- TRACK 2: SELECTED METEOROLOGICAL PLOT ---
    mCtx.save();
    mCtx.beginPath();
    mCtx.rect(padL, y2Top, plotW, h2);
    mCtx.clip();
    drawCrispPrecipBars(s, tStart, tEnd, tToX, plotW, tSpan, y2Bot, h2);
    mCtx.restore();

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
      var padTemp = Math.max(5, (maxT - minT) * 0.16);
      minT = Math.floor((minT - padTemp) / 5) * 5;
      maxT = Math.ceil((maxT + padTemp) / 5) * 5;
      if (maxT - minT < 10) maxT = minT + 10;

      function tempToY2(valDisp) { return y2Bot - ((valDisp - minT) / (maxT - minT)) * h2; }

      mCtx.font = 'bold ' + fAxis + 'px sans-serif';
      mCtx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      mCtx.lineWidth = 1;
      for (var g = 0; g <= 3; g++) {
        var fracT = g / 3;
        var tv2 = minT + fracT * (maxT - minT);
        var gy2 = tempToY2(tv2);
        mCtx.beginPath(); mCtx.moveTo(padL, gy2); mCtx.lineTo(padL + plotW, gy2); mCtx.stroke();
        mCtx.fillStyle = '#f8fafc';
        mCtx.textAlign = 'right';
        mCtx.fillText(Math.round(tv2) + (useFahrenheit ? '°F' : '°C'), padL - 6, gy2 + 3.5);
      }

      mCtx.fillStyle = '#4ade80';
      mCtx.textAlign = 'left';
      mCtx.fillText('10+ mm/h', padL + plotW + 6, y2Top + Math.round(h2 * 0.24));
      mCtx.fillText('2.5 mm/h', padL + plotW + 6, y2Top + Math.round(h2 * 0.61));
      mCtx.fillText('0 mm/h', padL + plotW + 6, y2Bot);

      mCtx.save();
      mCtx.beginPath();
      mCtx.rect(padL, y2Top, plotW, h2);
      mCtx.clip();

      function drawTSeries(arrC, color) {
        mCtx.strokeStyle = color;
        mCtx.lineWidth = 2.7;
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
      mCtx.restore();

      mCtx.font = 'bold ' + fTitle + 'px sans-serif';
      var t2A = 'Temperature   ';
      var t2B = 'Dewpoint   ';
      var t2C = 'Precip Bars (Cyan ≤0°C)';
      var box2W = mCtx.measureText(t2A + t2B + t2C).width + 14;
      mCtx.fillStyle = 'rgba(6, 13, 26, 0.84)';
      mCtx.fillRect(padL + 6, y2Top + 4, box2W, boxH);
      mCtx.textAlign = 'left';
      var ty2 = y2Top + 4 + Math.round(boxH * 0.74);
      mCtx.fillStyle = '#fb7185';
      mCtx.fillText(t2A, padL + 12, ty2);
      var o2A = mCtx.measureText(t2A).width;
      mCtx.fillStyle = '#4ade80';
      mCtx.fillText(t2B, padL + 12 + o2A, ty2);
      var o2B = mCtx.measureText(t2B).width;
      mCtx.fillStyle = '#7dd3fc';
      mCtx.fillText(t2C, padL + 12 + o2A + o2B, ty2);

    } else if (meteoTrack2Mode === 'moisture') {
      var maxQ = 8, maxPw = 30;
      for (var tm = tStart; tm <= tEnd; tm++) {
        if (!isNaN(s.mixingRatioGkg[tm]) && s.mixingRatioGkg[tm] > maxQ) maxQ = s.mixingRatioGkg[tm];
        if (!isNaN(s.pwat[tm]) && s.pwat[tm] > maxPw) maxPw = s.pwat[tm];
      }
      maxQ = Math.ceil((maxQ * 1.15) / 4) * 4;
      maxPw = Math.ceil((maxPw * 1.15) / 10) * 10;

      function qToY2(qVal) { return y2Bot - (Math.max(0, qVal) / maxQ) * h2; }
      function pwToY2(pwVal) { return y2Bot - (Math.max(0, pwVal) / maxPw) * h2; }

      mCtx.font = 'bold ' + fAxis + 'px sans-serif';
      mCtx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      mCtx.lineWidth = 1;
      for (var gm = 0; gm <= 3; gm++) {
        var fm = gm / 3;
        var gym = y2Bot - fm * h2;
        mCtx.beginPath(); mCtx.moveTo(padL, gym); mCtx.lineTo(padL + plotW, gym); mCtx.stroke();
        mCtx.fillStyle = '#4ade80';
        mCtx.textAlign = 'right';
        mCtx.fillText((fm * maxQ).toFixed(0) + ' g/kg', padL - 6, gym + 3.5);
        mCtx.fillStyle = '#38bdf8';
        mCtx.textAlign = 'left';
        mCtx.fillText(Math.round(fm * maxPw) + ' mm', padL + plotW + 6, gym + 3.5);
      }

      mCtx.save();
      mCtx.beginPath();
      mCtx.rect(padL, y2Top, plotW, h2);
      mCtx.clip();

      mCtx.strokeStyle = '#38bdf8';
      mCtx.lineWidth = 2.4;
      mCtx.beginPath();
      var pwDown = false;
      for (var tpw = tStart; tpw <= tEnd; tpw++) {
        if (isNaN(s.pwat[tpw]) || activeMeteogram.clipped[tpw]) { pwDown = false; continue; }
        var xpw = tToX(tpw), ypw = pwToY2(s.pwat[tpw]);
        if (!pwDown) { mCtx.moveTo(xpw, ypw); pwDown = true; }
        else mCtx.lineTo(xpw, ypw);
      }
      mCtx.stroke();

      mCtx.strokeStyle = '#4ade80';
      mCtx.lineWidth = 2.8;
      mCtx.beginPath();
      var qDown = false;
      for (var tq = tStart; tq <= tEnd; tq++) {
        if (isNaN(s.mixingRatioGkg[tq]) || activeMeteogram.clipped[tq]) { qDown = false; continue; }
        var xq = tToX(tq), yq = qToY2(s.mixingRatioGkg[tq]);
        if (!qDown) { mCtx.moveTo(xq, yq); qDown = true; }
        else mCtx.lineTo(xq, yq);
      }
      mCtx.stroke();
      mCtx.restore();

      mCtx.font = 'bold ' + fTitle + 'px sans-serif';
      var mA = 'Mixing Ratio (g/kg)   ';
      var mB = 'Column PWAT (mm)   ';
      var mC = 'Precip Bars';
      var boxMW = mCtx.measureText(mA + mB + mC).width + 14;
      mCtx.fillStyle = 'rgba(6, 13, 26, 0.84)';
      mCtx.fillRect(padL + 6, y2Top + 4, boxMW, boxH);
      mCtx.textAlign = 'left';
      var tym = y2Top + 4 + Math.round(boxH * 0.74);
      mCtx.fillStyle = '#4ade80';
      mCtx.fillText(mA, padL + 12, tym);
      var omA = mCtx.measureText(mA).width;
      mCtx.fillStyle = '#38bdf8';
      mCtx.fillText(mB, padL + 12 + omA, tym);
      var omB = mCtx.measureText(mB).width;
      mCtx.fillStyle = '#86efac';
      mCtx.fillText(mC, padL + 12 + omA + omB, tym);

    } else {
      var maxAbsAsc = 15, maxWspd = 35;
      for (var tv = tStart; tv <= tEnd; tv++) {
        if (!isNaN(s.ascentHpaHr[tv])) {
          var absA = Math.min(90, Math.abs(s.ascentHpaHr[tv]));
          if (absA > maxAbsAsc) maxAbsAsc = absA;
        }
        if (!isNaN(s.wspdKt[tv]) && s.wspdKt[tv] > maxWspd) maxWspd = s.wspdKt[tv];
      }
      maxAbsAsc = Math.ceil((maxAbsAsc * 1.15) / 5) * 5;
      maxWspd = Math.ceil((maxWspd * 1.15) / 15) * 15;

      var yZero = y2Top + h2 * 0.52;
      var maxHalfH = Math.min(yZero - (y2Top + boxH + 4), y2Bot - yZero - 3);
      if (maxHalfH < 14) {
        yZero = y2Top + h2 * 0.5;
        maxHalfH = h2 * 0.44;
      }

      function wspdToY2(kt) { return y2Bot - (Math.max(0, kt) / maxWspd) * h2; }

      mCtx.font = 'bold ' + fAxis + 'px sans-serif';
      mCtx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      mCtx.lineWidth = 1;

      var yTopAsc = yZero - maxHalfH;
      var yBotAsc = yZero + maxHalfH;
      [
        { y: yTopAsc, lbl: '↑+' + maxAbsAsc, col: '#34d399' },
        { y: yZero,   lbl: '0 hPa/h',        col: '#e2e8f0' },
        { y: yBotAsc, lbl: '↓−' + maxAbsAsc, col: '#fb923c' }
      ].forEach(function (row) {
        mCtx.beginPath(); mCtx.moveTo(padL, row.y); mCtx.lineTo(padL + plotW, row.y); mCtx.stroke();
        mCtx.fillStyle = row.col;
        mCtx.textAlign = 'right';
        mCtx.fillText(row.lbl, padL - 6, row.y + 3.5);
      });

      for (var gw = 0; gw <= 2; gw++) {
        var fw = gw / 2;
        var gyw = y2Bot - fw * h2;
        mCtx.fillStyle = '#c084fc';
        mCtx.textAlign = 'left';
        mCtx.fillText(Math.round(fw * maxWspd) + ' kt', padL + plotW + 6, gyw + 3.5);
      }

      mCtx.save();
      mCtx.beginPath();
      mCtx.rect(padL, y2Top, plotW, h2);
      mCtx.clip();

      mCtx.strokeStyle = '#c084fc';
      mCtx.lineWidth = 2.2;
      mCtx.beginPath();
      var wsDown = false;
      for (var tws = tStart; tws <= tEnd; tws++) {
        if (isNaN(s.wspdKt[tws]) || activeMeteogram.clipped[tws]) { wsDown = false; continue; }
        var xws = tToX(tws), yws = wspdToY2(s.wspdKt[tws]);
        if (!wsDown) { mCtx.moveTo(xws, yws); wsDown = true; }
        else mCtx.lineTo(xws, yws);
      }
      mCtx.stroke();

      drawVerticalMotionArrows(s, activeMeteogram.clipped, tStart, tEnd, tToX, plotW, tSpan, yZero, maxHalfH, maxAbsAsc);
      mCtx.restore();

      mCtx.font = 'bold ' + fTitle + 'px sans-serif';
      var vA = '↑ Ascent   ';
      var vB = '↓ Subsidence (−ω)   ';
      var vC = 'Wind Speed (kt)';
      var boxVW = mCtx.measureText(vA + vB + vC).width + 14;
      mCtx.fillStyle = 'rgba(6, 13, 26, 0.84)';
      mCtx.fillRect(padL + 6, y2Top + 4, boxVW, boxH);
      mCtx.textAlign = 'left';
      var tyv = y2Top + 4 + Math.round(boxH * 0.74);
      mCtx.fillStyle = '#34d399';
      mCtx.fillText(vA, padL + 12, tyv);
      var ovA = mCtx.measureText(vA).width;
      mCtx.fillStyle = '#fb923c';
      mCtx.fillText(vB, padL + 12 + ovA, tyv);
      var ovB = mCtx.measureText(vB).width;
      mCtx.fillStyle = '#c084fc';
      mCtx.fillText(vC, padL + 12 + ovA + ovB, tyv);
    }

    // --- X-AXIS TIME TICKS (DAY OF WEEK + MST) ---
    var tickStepHrs = tSpan <= 42 ? 6 : (tSpan <= 110 ? 12 : (tSpan <= 200 ? 24 : 48));
    var includeTickHour = tickStepHrs < 24;
    mCtx.font = 'bold ' + fAxis + 'px sans-serif';
    mCtx.textAlign = 'center';
    mCtx.fillStyle = '#e2e8f0';

    var lastLabelRight = padL - 10;
    for (var tx = tStart; tx <= tEnd; tx++) {
      var relHr = Math.round(activeMeteogram.relHours[tx]);
      if (relHr % tickStepHrs === 0) {
        var xx = tToX(tx);
        mCtx.strokeStyle = 'rgba(100, 116, 139, 0.28)';
        mCtx.lineWidth = 1;
        mCtx.beginPath();
        mCtx.moveTo(xx, y1Top); mCtx.lineTo(xx, y1Bot);
        mCtx.moveTo(xx, y2Top); mCtx.lineTo(xx, y2Bot);
        mCtx.stroke();

        var mstLbl = formatMstAxisTick(windField.times[tx], includeTickHour);
        var fullTick = (relHr >= 0 ? '+' : '') + relHr + 'h · ' + mstLbl;
        var halfW = mCtx.measureText(fullTick).width * 0.5 + 8;
        if (xx - halfW > lastLabelRight && xx - halfW > padL - 6 && xx + halfW < padL + plotW + 6) {
          mCtx.fillText(fullTick, xx, cssH - 6);
          lastLabelRight = xx + halfW;
        }
      }
    }

    // --- NON-OVERLAPPING NOW & SEED VERTICAL MARKERS ---
    function drawVerticalLine(idx, color, dash, width) {
      if (idx < tStart || idx > tEnd) return;
      var vx = tToX(idx);
      mCtx.save();
      mCtx.strokeStyle = color;
      mCtx.lineWidth = width;
      if (dash) mCtx.setLineDash(dash);
      mCtx.beginPath();
      mCtx.moveTo(vx, y1Top); mCtx.lineTo(vx, y2Bot);
      mCtx.stroke();
      mCtx.restore();
    }

    var nowIn = (windField.nowIdx >= tStart && windField.nowIdx <= tEnd);
    var seedIn = (anchorTIdx >= tStart && anchorTIdx <= tEnd);
    var xNow = tToX(windField.nowIdx);
    var xSeed = tToX(anchorTIdx);

    mCtx.font = 'bold ' + fTag + 'px sans-serif';
    var midGapY = y1Bot + Math.round(gapMid * 0.72);

    if (nowIn && seedIn && windField.nowIdx === anchorTIdx) {
      drawVerticalLine(anchorTIdx, '#4ade80', [5, 3], 1.8);
      mCtx.fillStyle = '#7dd3fc';
      mCtx.textAlign = 'center';
      var cxMerge = Math.max(padL + 38, Math.min(padL + plotW - 38, xSeed));
      mCtx.fillText('NOW · SEED t₀', cxMerge, midGapY);
    } else if (nowIn && seedIn && Math.abs(xSeed - xNow) < 76) {
      drawVerticalLine(windField.nowIdx, 'rgba(56, 189, 248, 0.8)', [3, 3], 1.5);
      drawVerticalLine(anchorTIdx, '#4ade80', [5, 3], 1.7);
      var nowLeft = xNow <= xSeed;
      mCtx.fillStyle = '#38bdf8';
      mCtx.textAlign = nowLeft ? 'right' : 'left';
      mCtx.fillText('NOW', xNow + (nowLeft ? -4 : 4), midGapY);

      mCtx.fillStyle = '#4ade80';
      mCtx.textAlign = nowLeft ? 'left' : 'right';
      mCtx.fillText('SEED t₀', xSeed + (nowLeft ? 4 : -4), midGapY);
    } else {
      if (nowIn) {
        drawVerticalLine(windField.nowIdx, 'rgba(56, 189, 248, 0.8)', [3, 3], 1.5);
        mCtx.fillStyle = '#38bdf8';
        mCtx.textAlign = 'center';
        mCtx.fillText('NOW', Math.max(padL + 18, Math.min(padL + plotW - 18, xNow)), midGapY);
      }
      if (seedIn) {
        drawVerticalLine(anchorTIdx, '#4ade80', [5, 3], 1.7);
        mCtx.fillStyle = '#4ade80';
        mCtx.textAlign = 'center';
        mCtx.fillText('SEED t₀', Math.max(padL + 26, Math.min(padL + plotW - 26, xSeed)), midGapY);
      }
    }

    drawVerticalLine(currentTIdx, '#facc15', null, 2.1);

    if (currentTIdx >= tStart && currentTIdx <= tEnd && !isNaN(s.pHpa[currentTIdx])) {
      var cxCur = tToX(currentTIdx), cyCur = pToY1(s.pHpa[currentTIdx]);
      mCtx.beginPath();
      mCtx.arc(cxCur, cyCur, 4.8, 0, Math.PI * 2);
      mCtx.fillStyle = '#facc15';
      mCtx.fill();
      mCtx.lineWidth = 1.7;
      mCtx.strokeStyle = '#ffffff';
      mCtx.stroke();
    }

    if (meteoHoverTIdx !== null && meteoHoverTIdx >= tStart && meteoHoverTIdx <= tEnd) {
      drawVerticalLine(meteoHoverTIdx, 'rgba(248, 250, 252, 0.55)', [2, 2], 1.3);
    }

    mCtx.strokeStyle = '#3b557d';
    mCtx.lineWidth = 1.2;
    mCtx.strokeRect(padL, y1Top, plotW, h1);
    mCtx.strokeRect(padL, y2Top, plotW, h2);

    mCtx.restore();
    updateMeteoReadout(meteoHoverTIdx !== null ? meteoHoverTIdx : currentTIdx);
  }

  var meteoScrubbing = false;
  function xToMeteoTIdx(clientX) {
    var rect = meteoCanvas.getBoundingClientRect();
    var x = clientX - rect.left;
    var frac = Math.max(0, Math.min(1, (x - meteoChartBox.x0) / Math.max(1, meteoChartBox.x1 - meteoChartBox.x0)));
    return Math.round(meteoChartBox.tMin + frac * (meteoChartBox.tMax - meteoChartBox.tMin));
  }

  meteoCanvas.addEventListener('mousedown', function (e) {
    if (!windField) return;
    e.stopPropagation();
    meteoScrubbing = true;
    var idx = xToMeteoTIdx(e.clientX);
    timeSlider.value = idx;
    updateTimelineUI(idx);
  });

  meteoCanvas.addEventListener('mousemove', function (e) {
    if (!windField || meteoWinAction) return;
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

  meteoCanvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    var steps = [18, 36, 48, 72, 120, 168, 336];
    var curPos = 2;
    for (var i = 0; i < steps.length; i++) {
      if (meteoSpanHrs >= steps[i]) curPos = i;
    }
    var nextPos = Math.max(0, Math.min(steps.length - 1, curPos + (e.deltaY > 0 ? 1 : -1)));
    meteoSpanHrs = steps[nextPos];
    updateZoomBadgeText();
    drawMeteogram();
  }, { passive: false });

  // --- 8. MAIN MAP CANVAS COMPOSITOR ---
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
    var rem = getUiRemPx();

    ctx.fillStyle = '#06101e';
    ctx.fillRect(0, 0, W, H);

    drawCulledFeatures(mapData.land, vb, true, '#121f33', null, 0);
    drawCulledFeatures(mapData.lakes, vb, true, '#06101e', '#1e3a5f', 0.7);

    ctx.strokeStyle = 'rgba(51, 65, 85, 0.34)';
    ctx.lineWidth = 0.8;
    ctx.fillStyle = '#64748b';
    ctx.font = Math.round(rem * 0.82) + 'px sans-serif';
    for (var lat = -70; lat <= 70; lat += 10) {
      var py = project(lat, view.lon)[1];
      if (py >= 0 && py <= H) {
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
        ctx.fillText(lat + '°', W - 34, py - 3);
      }
    }
    for (var lon = -180; lon <= 180; lon += 10) {
      var px = project(view.lat, lon)[0];
      if (px >= 0 && px <= W) {
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
        ctx.fillText(lon + '°', px + 3, 14);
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
    drawCulledFeatures(mapData.states, vb, false, null, 'rgba(148, 163, 184, 0.45)', 0.9);
    drawCulledFeatures(mapData.borders, vb, false, null, 'rgba(226, 232, 240, 0.72)', 1.3);
    drawCulledFeatures(mapData.coast, vb, false, null, 'rgba(241, 245, 249, 0.82)', 1.35);

    ctx.font = Math.round(rem * 0.84) + 'px sans-serif';
    for (var c = 0; c < CITIES.length; c++) {
      var city = CITIES[c];
      if (view.scale < city.minS) continue;
      if (city.lat < vb.minLat || city.lat > vb.maxLat || city.lon < vb.minLon || city.lon > vb.maxLon) continue;
      var cp = project(city.lat, city.lon);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(cp[0] - 1.5, cp[1] - 1.5, 3.2, 3.2);
      ctx.fillStyle = 'rgba(241, 245, 249, 0.90)';
      ctx.fillText(city.n, cp[0] + 5, cp[1] + 3.5);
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
        color: 'rgba(253, 224, 71, 0.82)',
        labelColor: '#fde047',
        majorWidth: 1.6,
        minorWidth: 1.05,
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
            ctx.font = 'bold ' + Math.round(rem * 1.25) + 'px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillStyle = isMax ? '#60a5fa' : '#f87171';
            ctx.fillText(isMax ? 'H' : 'L', ep[0], ep[1]);
            ctx.font = 'bold ' + Math.round(rem * 0.82) + 'px sans-serif';
            ctx.fillText(Math.round(vCenter), ep[0], ep[1] + Math.round(rem * 0.95));
            ctx.restore();
          }
        }
      }
    }

    if (showHeightContours) {
      var ghGrid = Engine.buildUpsampledGrid(windField, windField.fields.gh, currentTIdx, 4);
      var ghLvl = windField.ghLevel;
      var zInt = (ghLvl === '250hPa') ? 12 : ((ghLvl === '400hPa' || ghLvl === '500hPa') ? 6 : 3);
      var eqCutoff = (ghLvl === '925hPa' || ghLvl === '850hPa' || ghLvl === '700hPa') ? 7.5 : 4.0;
      drawContours(ghGrid, zInt, {
        color: 'rgba(226, 232, 240, 0.88)',
        labelColor: '#f8fafc',
        majorWidth: 1.85,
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

    for (var i = 0; i < trajectories.length; i++) {
      var isCenterTraj = (i === 0);
      if (!showPaths && !(meteogramOpen && isCenterTraj)) continue;

      var tr = trajectories[i];

      ctx.save();
      ctx.strokeStyle = isCenterTraj ? 'rgba(216, 180, 254, 0.94)' : 'rgba(192, 132, 252, 0.68)';
      ctx.lineWidth = isCenterTraj ? 2.4 : 1.35;
      ctx.setLineDash([5, 4]);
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
      ctx.strokeStyle = isCenterTraj ? '#fb923c' : 'rgba(251, 146, 60, 0.72)';
      ctx.lineWidth = isCenterTraj ? 2.6 : 1.45;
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

    var atSeedTime = (currentTIdx === anchorTIdx);
    if (!atSeedTime) {
      ctx.save();
      ctx.globalAlpha = 0.44;
      if (showParcelRing && seedOffsets.length > RING_COUNT) {
        var seedRingPts = [];
        for (var sr = 1; sr <= RING_COUNT; sr++) {
          var srLL = seedLatLon(sr);
          seedRingPts.push(project(srLL.lat, srLL.lon));
        }
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3, 3]);
        traceSmoothClosedRing(seedRingPts);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      var cpGhost = project(centerSeed.lat, centerSeed.lon);
      ctx.beginPath();
      ctx.arc(cpGhost[0], cpGhost[1], 6.0, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    }

    if (showParcelRing && trajectories.length > RING_COUNT) {
      var ringPts = [];
      for (var rIdx = 1; rIdx <= RING_COUNT; rIdx++) {
        var rPt = trajectories[rIdx][currentTIdx];
        ringPts.push(project(rPt.lat, rPt.lon));
      }
      ctx.save();
      ctx.fillStyle = 'rgba(34, 197, 94, 0.25)';
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2.2;
      traceSmoothClosedRing(ringPts);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      for (var a = 1; a <= RING_COUNT; a++) {
        var apt = trajectories[a][currentTIdx];
        var ap = project(apt.lat, apt.lon);
        ctx.beginPath();
        ctx.arc(ap[0], ap[1], 4.2, 0, Math.PI * 2);
        ctx.fillStyle = apt.clipped ? '#ef4444' : (apt.convecting ? '#fb923c' : '#22c55e');
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    var cNode = trajectories[0][currentTIdx];
    var cPos = project(cNode.lat, cNode.lon);

    if (cNode.convecting) {
      ctx.beginPath();
      ctx.arc(cPos[0], cPos[1], 10.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(251, 146, 60, 0.42)';
      ctx.fill();
    }

    if (meteogramOpen) {
      ctx.beginPath();
      ctx.arc(cPos[0], cPos[1], 9.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2.3;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(cPos[0], cPos[1], showParcelRing ? 5.8 : 6.8, 0, Math.PI * 2);
    ctx.fillStyle = cNode.clipped ? '#ef4444' : (cNode.convecting ? '#fb923c' : (meteogramOpen ? '#facc15' : '#38bdf8'));
    ctx.fill();
    ctx.lineWidth = 2.0;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // --- 9. SHAPE-PRESERVING PARCEL HIT-TESTING, DRAG, 6-POINT RESHAPE & MAP PAN ---
  var dragState = null;
  var inspCoords = document.getElementById('inspCoords');
  var inspData = document.getElementById('inspData');

  function pointInPolygon(x, y, polyPts) {
    var inside = false;
    for (var i = 0, j = polyPts.length - 1; i < polyPts.length; j = i++) {
      var xi = polyPts[i][0], yi = polyPts[i][1];
      var xj = polyPts[j][0], yj = polyPts[j][1];
      var intersect = ((yi > y) !== (yj > y)) &&
        (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function hitTestParcelOnMap(mx, my) {
    if (!windField || !trajectories.length) return null;

    var cAct = trajectories[0][currentTIdx];
    var cpAct = project(cAct.lat, cAct.lon);
    var distCenter = Math.hypot(mx - cpAct[0], my - cpAct[1]);

    if (!showParcelRing || trajectories.length <= RING_COUNT) {
      if (distCenter <= 12) return { action: 'move-active' };
      if (currentTIdx !== anchorTIdx) {
        var cpSeedOnly = project(centerSeed.lat, centerSeed.lon);
        if (Math.hypot(mx - cpSeedOnly[0], my - cpSeedOnly[1]) <= 11) return { action: 'move-seed' };
      }
      return null;
    }

    var ringScreen = [];
    var avgRimRadiusPx = 0;
    for (var i = 1; i <= RING_COUNT; i++) {
      var pt = trajectories[i][currentTIdx];
      var sp = project(pt.lat, pt.lon);
      ringScreen.push(sp);
      avgRimRadiusPx += Math.hypot(sp[0] - cpAct[0], sp[1] - cpAct[1]);
    }
    avgRimRadiusPx /= RING_COUNT;

    if (distCenter <= 9.5) return { action: 'move-active' };

    if (avgRimRadiusPx >= 14) {
      var bestIdx = -1, bestD = 9.5;
      for (var r = 0; r < ringScreen.length; r++) {
        var d = Math.hypot(mx - ringScreen[r][0], my - ringScreen[r][1]);
        if (d <= bestD) {
          bestD = d;
          bestIdx = r + 1;
        }
      }
      if (bestIdx > 0) return { action: 'rim', parcelIdx: bestIdx };
    }

    if ((ringScreen.length >= 3 && pointInPolygon(mx, my, ringScreen)) ||
        distCenter <= Math.max(12, avgRimRadiusPx + 4)) {
      return { action: 'move-active' };
    }

    if (currentTIdx !== anchorTIdx) {
      var cpSeed = project(centerSeed.lat, centerSeed.lon);
      if (Math.hypot(mx - cpSeed[0], my - cpSeed[1]) <= 11) return { action: 'move-seed' };
    }

    return null;
  }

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
      '<b>Wind:</b> ' + degToCompass(dirDeg) + ' (' + Math.round(dirDeg) + '°) @ ' + Math.round(spdKt) + ' kt' +
      (pwat !== null ? ' &nbsp;|&nbsp; <b>PWAT:</b> ' + pwat.toFixed(1) + ' mm' : '') +
      (prcp >= 0.08 ? '<br><b>Precip Rate:</b> ' + prcp.toFixed(2) + ' mm/hr' : '');
  }

  canvas.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    var mx = e.clientX, my = e.clientY;
    var clickLL = unproject(mx, my);
    var hit = hitTestParcelOnMap(mx, my);

    if (hit) {
      if (hit.action === 'move-active') {
        var cAct = trajectories[0][currentTIdx];
        dragState = {
          mode: 'move-active',
          moved: false,
          startX: mx,
          startY: my,
          grabDLat: cAct.lat - clickLL.lat,
          grabDLon: cAct.lon - clickLL.lon
        };
        canvas.style.cursor = 'grabbing';
        return;
      }
      if (hit.action === 'rim') {
        dragState = {
          mode: 'rim',
          moved: false,
          seedIdx: hit.parcelIdx,
          startX: mx,
          startY: my
        };
        canvas.style.cursor = 'crosshair';
        return;
      }
      if (hit.action === 'move-seed') {
        dragState = {
          mode: 'move-seed',
          moved: false,
          startX: mx,
          startY: my,
          grabDLat: centerSeed.lat - clickLL.lat,
          grabDLon: centerSeed.lon - clickLL.lon
        };
        canvas.style.cursor = 'grabbing';
        return;
      }
    }

    dragState = {
      mode: 'pan',
      moved: false,
      startX: mx,
      startY: my,
      startMercY: mercY(view.lat),
      startLon: view.lon
    };
    canvas.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', function (e) {
    if (meteoWinAction) {
      var mins = getMeteoMinSize();
      var dx = e.clientX - meteoWinAction.startX;
      var dy = e.clientY - meteoWinAction.startY;
      if (meteoWinAction.type === 'move') {
        applyMeteoBounds(
          meteoWinAction.left + dx,
          meteoWinAction.top + dy,
          meteoWinAction.width,
          meteoWinAction.height
        );
      } else {
        var dir = meteoWinAction.dir;
        var nLeft = meteoWinAction.left;
        var nTop = meteoWinAction.top;
        var nW = meteoWinAction.width;
        var nH = meteoWinAction.height;

        if (dir.indexOf('e') >= 0) {
          nW = Math.max(mins.w, meteoWinAction.width + dx);
        }
        if (dir.indexOf('s') >= 0) {
          nH = Math.max(mins.h, meteoWinAction.height + dy);
        }
        if (dir.indexOf('w') >= 0) {
          var maxLeft = meteoWinAction.left + meteoWinAction.width - mins.w;
          nLeft = Math.max(8, Math.min(maxLeft, meteoWinAction.left + dx));
          nW = meteoWinAction.width + (meteoWinAction.left - nLeft);
        }
        if (dir.indexOf('n') >= 0) {
          var maxTop = meteoWinAction.top + meteoWinAction.height - mins.h;
          nTop = Math.max(8, Math.min(maxTop, meteoWinAction.top + dy));
          nH = meteoWinAction.height + (meteoWinAction.top - nTop);
        }
        applyMeteoBounds(nLeft, nTop, nW, nH);
        drawMeteogram();
      }
      return;
    }

    var ll = unproject(e.clientX, e.clientY);
    lastCursorLL = ll;
    updateInspector(ll.lat, ll.lon);

    if (!dragState) {
      if (e.target === canvas) {
        var hoverHit = hitTestParcelOnMap(e.clientX, e.clientY);
        if (!hoverHit) canvas.style.cursor = 'grab';
        else if (hoverHit.action === 'rim') canvas.style.cursor = 'crosshair';
        else canvas.style.cursor = 'move';
      }
      return;
    }

    var movePx = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);

    if (dragState.mode === 'pan') {
      view.lon = dragState.startLon - (e.clientX - dragState.startX) / view.scale;
      var nextMercY = dragState.startMercY + (e.clientY - dragState.startY) / view.scale;
      view.lat = Math.max(-75, Math.min(78, invMercY(nextMercY)));
      drawAll();
    } else if (dragState.mode === 'move-active') {
      if (movePx < 2 && !dragState.moved) return;
      if (!dragState.moved) {
        snapshotActiveParcelShapeAtCurrentT();
        dragState.moved = true;
      }
      centerSeed.lat = Math.max(windField.minLat + 0.3, Math.min(windField.maxLat - 0.3, ll.lat + dragState.grabDLat));
      centerSeed.lon = Math.max(windField.minLon + 0.3, Math.min(windField.maxLon - 0.3, ll.lon + dragState.grabDLon));
      recomputeAllTrajectories();
      updateTimelineUI(currentTIdx);
    } else if (dragState.mode === 'move-seed') {
      if (movePx < 2 && !dragState.moved) return;
      dragState.moved = true;
      centerSeed.lat = Math.max(windField.minLat + 0.3, Math.min(windField.maxLat - 0.3, ll.lat + dragState.grabDLat));
      centerSeed.lon = Math.max(windField.minLon + 0.3, Math.min(windField.maxLon - 0.3, ll.lon + dragState.grabDLon));
      recomputeAllTrajectories();
      drawAll();
    } else if (dragState.mode === 'rim') {
      if (movePx < 2 && !dragState.moved) return;
      if (!dragState.moved) {
        if (currentTIdx !== anchorTIdx) snapshotActiveParcelShapeAtCurrentT();
        dragState.moved = true;
      }
      var cosSeed = Math.max(0.2, Math.cos(centerSeed.lat * DEG2RAD));
      seedOffsets[dragState.seedIdx].dyDeg = ll.lat - centerSeed.lat;
      seedOffsets[dragState.seedIdx].dxDeg = (ll.lon - centerSeed.lon) * cosSeed;
      recomputeAllTrajectories();
      updateTimelineUI(currentTIdx);
    }
  });

  window.addEventListener('mouseup', function (e) {
    if (meteoWinAction) {
      meteoWinAction = null;
      return;
    }
    if (dragState) {
      dragState = null;
      if (e.target === canvas) {
        var h = hitTestParcelOnMap(e.clientX, e.clientY);
        canvas.style.cursor = !h ? 'grab' : (h.action === 'rim' ? 'crosshair' : 'move');
      }
    }
    meteoScrubbing = false;
  });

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
    if (meteogramOpen) ensureMeteoWindowGeometry();
    drawAll();
    if (meteogramOpen) drawMeteogram();
  }
  window.addEventListener('resize', resizeCanvas);

  // --- 10. UI CONTROLS, 10m AUTO-MSLP, R-KEY RESET & TIMELINE ---
  var modelSelect = document.getElementById('modelSelect');
  var levelSelect = document.getElementById('levelSelect');
  var omegaSourceSelect = document.getElementById('omegaSourceSelect');
  var timeSlider = document.getElementById('timeSlider');
  var playBtn = document.getElementById('playBtn');
  var nowBtn = document.getElementById('nowBtn');
  var seedTimeBtn = document.getElementById('seedTimeBtn');
  var resetParcelBtn = document.getElementById('resetParcelBtn');
  var btnParcelRing = document.getElementById('btnParcelRing');
  var lblParcelRing = document.getElementById('lblParcelRing');
  var btnPaths = document.getElementById('btnPaths');
  var lblPaths = document.getElementById('lblPaths');
  var parcelHintEl = document.getElementById('parcelHint');
  var toggleMeteoBtn = document.getElementById('toggleMeteoBtn');
  var lblMeteoBtn = document.getElementById('lblMeteoBtn');
  var btnVertical3D = document.getElementById('btnVertical3D');
  var lblVertical3D = document.getElementById('lblVertical3D');
  var btnConvection = document.getElementById('btnConvection');
  var lblConvection = document.getElementById('lblConvection');
  var btnHeight = document.getElementById('btnHeight');
  var btnMslp = document.getElementById('btnMslp');
  var btnBarbs = document.getElementById('btnBarbs');
  var runBadge = document.getElementById('runBadge');
  var nowTickEl = document.getElementById('nowTick');
  var seedTickEl = document.getElementById('seedTick');

  function syncOverlayButtonsUI() {
    btnHeight.classList.toggle('layer-on', showHeightContours);
    btnMslp.classList.toggle('layer-on', showMslpContours);
    btnBarbs.classList.toggle('layer-on', showWindBarbs);
  }

  function syncParcelControlsUI() {
    lblParcelRing.textContent = '2D Parcel: ' + (showParcelRing ? 'ON' : 'OFF');
    btnParcelRing.classList.toggle('layer-on', showParcelRing);

    lblPaths.textContent = 'Trajectory Paths: ' + (showPaths ? 'ON' : 'OFF');
    btnPaths.classList.toggle('layer-on', showPaths);

    if (parcelHintEl) {
      parcelHintEl.innerHTML = showParcelRing
        ? 'Drag parcel to move, drag 6 rim dots to reshape, or press <b>R</b> to reset at cursor.'
        : '2D parcel hidden — drag anchor dot on map, or press <b>R</b> to reset at cursor.';
    }
  }

  btnParcelRing.onclick = function () {
    showParcelRing = !showParcelRing;
    syncParcelControlsUI();
    recomputeAllTrajectories();
    drawAll();
  };

  btnPaths.onclick = function () {
    showPaths = !showPaths;
    syncParcelControlsUI();
    drawAll();
  };

  function setMeteogramOpen(openState) {
    meteogramOpen = Boolean(openState);
    meteogramPanel.classList.toggle('open', meteogramOpen);
    toggleMeteoBtn.classList.toggle('active', meteogramOpen);
    lblMeteoBtn.textContent = '📈 Meteogram: ' + (meteogramOpen ? 'ON' : 'OFF');
    if (meteogramOpen) {
      ensureMeteoWindowGeometry();
      refreshActiveMeteogram();
    }
    drawAll();
  }

  toggleMeteoBtn.onclick = function () { setMeteogramOpen(!meteogramOpen); };
  document.getElementById('closeMeteoBtn').onclick = function () { setMeteogramOpen(false); };

  meteoModeSelect.onchange = function (e) {
    meteoTrack2Mode = e.target.value;
    drawMeteogram();
  };

  function syncExperimentalPhysicsUI() {
    lblVertical3D.textContent = '3D Parcel Trace: ' + (enableVertical3D ? 'ON' : 'OFF');
    btnVertical3D.classList.toggle('layer-on', enableVertical3D);

    var convOn = enableConvection && enableVertical3D;
    lblConvection.textContent = 'Convection: ' + (convOn ? 'ON' : 'OFF');
    btnConvection.classList.toggle('conv-on', convOn);
  }

  btnVertical3D.onclick = function () {
    enableVertical3D = !enableVertical3D;
    if (!enableVertical3D) enableConvection = false;
    syncExperimentalPhysicsUI();
    recomputeAllTrajectories();
    drawAll();
  };

  btnConvection.onclick = function () {
    if (!enableConvection && !enableVertical3D) {
      enableVertical3D = true;
    }
    enableConvection = !enableConvection;
    syncExperimentalPhysicsUI();
    recomputeAllTrajectories();
    drawAll();
  };

  omegaSourceSelect.onchange = function (e) {
    omegaSourceMode = e.target.value === 'kinematic' ? 'kinematic' : 'model';
    recomputeAllTrajectories();
    drawAll();
  };

  function fmtSigned(hrs) { return (hrs >= 0 ? '+' : '') + hrs + 'h'; }

  function updateTimelineMarkers(nowIdx, seedIdx, maxIdx) {
    var nowPct = (nowIdx / maxIdx) * 100;
    var seedPct = (seedIdx / maxIdx) * 100;
    var diffPct = Math.abs(seedPct - nowPct);

    if (diffPct < 7.5) {
      var midPct = Math.max(5, Math.min(95, 0.5 * (nowPct + seedPct)));
      nowTickEl.style.left = midPct.toFixed(1) + '%';
      nowTickEl.style.transform = 'translateX(-50%)';
      nowTickEl.className = 'tick-marker tick-merged';
      nowTickEl.textContent = (nowIdx === seedIdx)
        ? '▼◆ NOW · SEED'
        : (nowIdx < seedIdx ? '▼ NOW · ◆ SEED' : '◆ SEED · ▼ NOW');
      seedTickEl.style.display = 'none';
    } else {
      seedTickEl.style.display = 'block';
      nowTickEl.className = 'tick-marker tick-now';
      nowTickEl.textContent = '▼ NOW';
      seedTickEl.className = 'tick-marker tick-seed';
      seedTickEl.textContent = '◆ SEED';

      nowTickEl.style.left = Math.max(2.5, Math.min(97.5, nowPct)).toFixed(1) + '%';
      seedTickEl.style.left = Math.max(2.5, Math.min(97.5, seedPct)).toFixed(1) + '%';
      nowTickEl.style.transform = 'translateX(-50%)';
      seedTickEl.style.transform = 'translateX(-50%)';
    }
  }

  function updateTimelineUI(tIdx) {
    currentTIdx = tIdx;
    if (!windField) return;
    var maxIdx = windField.times.length - 1;
    timeReadout.textContent = formatMstAndUtcFull(windField.times[tIdx]);

    document.getElementById('nowBadge').textContent = 'Now: ' + fmtSigned(tIdx - windField.nowIdx);
    document.getElementById('seedBadge').textContent = 'Δt: ' + fmtSigned(tIdx - anchorTIdx);

    updateTimelineMarkers(windField.nowIdx, anchorTIdx, maxIdx);

    drawAll();
    if (meteogramOpen) drawMeteogram();
  }

  var shadedBtns = document.querySelectorAll('#shadedChips .chip');
  shadedBtns.forEach(function (btn) {
    btn.onclick = function () {
      var fld = btn.getAttribute('data-field');
      if (fld === 'pwat' && windField && !windField.hasPwat) {
        showError('PWAT is unavailable in this snapshot.');
        return;
      }
      showError('');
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
    if (meteogramOpen) drawMeteogram();
  };

  btnHeight.onclick = function () {
    showHeightContours = !showHeightContours;
    syncOverlayButtonsUI();
    drawAll();
  };

  btnMslp.onclick = function () {
    showMslpContours = !showMslpContours;
    syncOverlayButtonsUI();
    drawAll();
  };

  btnBarbs.onclick = function () {
    showWindBarbs = !showWindBarbs;
    syncOverlayButtonsUI();
    drawAll();
  };

  resetParcelBtn.onclick = function () { resetParcelToMapCenter(); };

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

  function togglePlayback() {
    if (!windField) return;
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
  }
  playBtn.onclick = togglePlayback;

  // Keyboard shortcuts: Space = Play/Pause, Left/Right = ±1h (Shift ±6h), R = Reset Parcel at mouse cursor
  window.addEventListener('keydown', function (e) {
    if (!windField) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'select' || tag === 'input' || tag === 'textarea' || (e.target && e.target.closest('.info-icon'))) return;

    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayback();
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (lastCursorLL) resetParcelAt(lastCursorLL.lat, lastCursorLL.lon);
      else resetParcelToMapCenter();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      var step = e.shiftKey ? 6 : 1;
      var delta = e.key === 'ArrowRight' ? step : -step;
      var maxT = windField.times.length - 1;
      var nextIdx = Math.max(0, Math.min(maxT, currentTIdx + delta));
      timeSlider.value = nextIdx;
      updateTimelineUI(nextIdx);
    }
  });

  async function loadModel(keepExistingAnchor) {
    var modelId = modelSelect.value;
    var level = levelSelect.value;
    var modelShort = modelId === 'ecmwf' ? 'ECMWF' : 'GFS';

    showError('');
    runBadge.textContent = 'Loading ' + modelShort + '...';
    if (!windField) {
      timeReadout.textContent = 'Loading ' + modelShort + ' ' + level + '...';
    }

    try {
      var d = await Engine.fetchModelDomain(
        { modelId: modelId, level: level, forceRefresh: false },
        log,
        function (done, total) {
          timeReadout.textContent = 'Loading ' + modelShort + ' (' + done + '/' + total + ')...';
        }
      );

      windField = d;
      cachedRasterKey = '';

      if (!keepExistingAnchor) {
        centerSeed = { lat: 35.20, lon: -111.65 };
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
      resetParcelBtn.disabled = false;
      toggleMeteoBtn.disabled = false;

      runBadge.textContent = formatInitBanner(d.cycleTag);

      renderColorbar();
      recomputeAllTrajectories();
      updateTimelineUI(currentTIdx);
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      log('Load warning: ' + msg, 'log-err');
      runBadge.textContent = 'Data unavailable';
      showError(msg);
      if (!windField) {
        timeReadout.textContent = modelShort + ' Load Unavailable';
      }
    }
  }

  levelSelect.onchange = function () {
    var nextLevel = levelSelect.value;
    // Automatically switch to MSLP overlay on 10 m Surface, and back to Height contours on upper levels
    if (nextLevel === '10m') {
      showMslpContours = true;
      showHeightContours = false;
      syncOverlayButtonsUI();
    } else if (prevSelectedLevel === '10m') {
      showHeightContours = true;
      showMslpContours = false;
      syncOverlayButtonsUI();
    }
    prevSelectedLevel = nextLevel;
    loadModel(true);
  };

  modelSelect.onchange = function () { loadModel(true); };

  window.ModelTracersApp = {
    getParcelMeteogram: function () { return activeMeteogram; }
  };

  // Boot sequence
  resizeCanvas();
  renderColorbar();
  syncOverlayButtonsUI();
  syncParcelControlsUI();
  syncExperimentalPhysicsUI();
  setMeteogramOpen(false);
  Engine.loadNaturalEarthBasemap(log).then(function (compiled) {
    if (compiled && compiled.coast && compiled.coast.length) {
      mapData = compiled;
      drawAll();
    }
  });
  loadModel(false);
})();
