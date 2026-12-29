/* Tide · local canvas candlestick chart. All timestamps are Unix milliseconds. */
(() => {
  'use strict';

  const C = {
    base: '#10151f', grid: '#202734', axis: '#8793a8', border: '#293240',
    up: '#20c997', down: '#f05c72', fast: '#e3b65c', slow: '#a88af8',
    cursor: '#9aa9bd', cursorBg: '#374459', white: '#f5f8ff'
  };
  const MIN = 60000, DAY = MIN * 1440;
  const periods = { '1m': MIN, '5m': MIN * 5, '15m': MIN * 15, '1h': MIN * 60, '4h': MIN * 240, '1d': DAY };
  const timeSteps = [1, 2, 3, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720,
    ...[1, 2, 3, 5, 7, 10, 14, 21, 30, 60, 90, 180, 365].map(n => n * 1440)];
  const font = '11px "Segoe UI", Arial, "Microsoft YaHei", sans-serif';
  const bold = '600 ' + font;
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const pad = n => String(n).padStart(2, '0');
  const priceFormat = d => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const volumeFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });

  function timeText(ts, daily, full, anchor) {
    if (anchor != null) {
      const minutes = Math.round((ts - anchor - 1) / MIN);
      return 'T' + (minutes >= 0 ? '+' : '') + minutes + 'm';
    }
    const t = new Date(ts);
    const day = pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    const clock = pad(t.getHours()) + ':' + pad(t.getMinutes());
    if (full) return t.getFullYear() + '-' + day + (daily ? '' : '  ' + clock);
    return daily || clock === '00:00' ? day : clock;
  }

  function niceStep(raw, digits) {
    const base = 10 ** Math.floor(Math.log10(raw));
    const mult = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * base >= raw) || 10;
    return Math.max(1, Math.round(base * mult * 10 ** digits)) / 10 ** digits;
  }

  function average(rows, n) {
    let sum = 0;
    return rows.map((row, i) => {
      sum += row[4];
      if (i >= n) sum -= rows[i - n][4];
      return i + 1 >= n ? sum / n : null;
    });
  }

  // Preserve the same bar under the cursor across a history refresh, even if
  // old candles have rolled off the start of the exchange's history window.
  function indexFor(rows, ts) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid][0] < ts) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  class TideChart {
    constructor(container, onHover) {
      this.container = container;
      this.onHover = typeof onHover === 'function' ? onHover : () => {};
      this.rows = [];
      this.levels = [];
      this.showMA = true;
      this.digits = 2;
      this.number = priceFormat(2);
      this.ms = MIN;
      this.pointers = new Map();
      this.canvas = document.createElement('canvas');
      this.canvas.tabIndex = 0;
      this.canvas.setAttribute('role', 'img');
      this.canvas.setAttribute('aria-label', '价格与成交量 K 线图。滚轮缩放，拖动平移，双击复位。也可使用加减键、左右方向键和 Home 键。');
      this.canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;user-select:none;cursor:crosshair;';
      this.ctx = this.canvas.getContext('2d');
      container.appendChild(this.canvas);
      this.events = new AbortController();
      this.bindEvents();
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(container);
      window.addEventListener('resize', () => this.resize(), { signal: this.events.signal });
      this.resize();
    }

    setData(rows, interval, decimals, key) {
      const same = key === this.key && this.interval === interval && this.rows.length;
      let anchor, distance;
      if (same && !this.follow) {
        const i = clamp(Math.floor(this.right), 0, this.rows.length - 1);
        anchor = this.rows[i][0];
        distance = this.right - i;
      }
      this.ms = periods[interval] || MIN;
      this.key = key;
      this.interval = interval;
      this.digits = clamp(Number.isInteger(decimals) ? decimals : 2, 0, 10);
      this.number = priceFormat(this.digits);
      this.rows = (rows || []).filter(row => Array.isArray(row) && row.length >= 6)
        .map(row => row.slice(0, 6).map(Number))
        .filter(row => row.every(Number.isFinite) && row[0] > 0 && row[3] > 0 && row[2] >= row[3])
        .sort((a, b) => a[0] - b[0])
        .filter((row, i, list) => !list[i + 1] || list[i + 1][0] !== row[0]);
      if (!same) this.live = null;
      // A REST snapshot requested before a live tick may arrive after it.
      if (this.live && this.rows.length) this.mergeTick(this.live.price, this.live.ts);
      this.means();
      this.sizeAxes();
      if (!same || !this.rows.length) this.reset();
      else {
        if (anchor !== undefined) this.right = indexFor(this.rows, anchor) + distance;
        this.layout();
        this.schedule();
      }
    }

    tick(price, ts) {
      price = Number(price);
      ts = Number(ts);
      if (!(price > 0 && ts > 0) || !Number.isFinite(price + ts) || (this.live && ts < this.live.ts)) return;
      this.live = { price, ts };
      if (!this.rows.length || !this.mergeTick(price, ts)) return;
      this.means();
      this.layout();
      this.schedule();
    }

    mergeTick(price, ts) {
      const last = this.rows[this.rows.length - 1];
      if (ts < last[0]) return false;
      if (ts >= last[0] + this.ms) {
        // Never synthesize a series of flat bars across a network outage.
        const openTime = last[0] + Math.floor((ts - last[0]) / this.ms) * this.ms;
        this.rows.push([openTime, price, price, price, price, 0]);
      } else {
        if (price === last[4]) return false;
        last[2] = Math.max(last[2], price);
        last[3] = Math.min(last[3], price);
        last[4] = price;
      }
      return true;
    }

    setStudy(compute, config) {
      this.compute = compute;
      this.config = config;
      this.means();
      this.sizeAxes();
      this.layout();
      this.schedule();
    }

    setArtwork(tool, shapes, points) {
      if (this.tool !== tool) this.gesture = this.pending = null;
      this.tool = tool;
      this.shapes = shapes;
      this.points = points;
      this.lastTip = null;
      this.schedule();
    }

    // Annotations store times and prices, never canvas pixels.
    point(p, axis = this) {
      const x = clamp(Math.round(this.start + p.x / this.step), 0, this.rows.length - 1);
      const v = Math.max(10 ** -this.digits,
        axis.high - clamp(p.y / this.divider, 0, 1) * (axis.high - axis.low));
      return { t: this.rows[x][0], v: +v.toFixed(this.digits) };
    }

    grip(p) {
      if (!this.onAdjust || p.x < 0 || p.x > this.plot || p.y > this.divider) return;
      const nearest = (this.grips || []).filter(g => g.level.field)
        .map(g => [g, p.x <= g.width && Math.abs(p.y - g.center) < 10 ?
          0 : Math.abs(g.y - p.y) + 1])
        .sort((a,b) => a[1] - b[1])[0];
      return nearest && nearest[1] <= 7 ? nearest[0].level : null;
    }

    startGesture(p) {
      if (!(this.high > this.low) || this.mini || p.x > this.plot || p.y > this.divider) return;
      const point = this.point(p);
      if (this.tool) {
        this.gesture = { kind: this.tool, from: this.pending || point, to: point, origin: p };
        return;
      }
      const level = this.grip(p);
      if (level) {
        this.gesture = { level, origin: p, to: { v: level.price }, high: this.high, low: this.low };
        this.onPickLevel?.();
      }
    }

    endGesture(p) {
      const g = this.gesture;
      this.gesture = null;
      const moved = Math.hypot(g.origin.x - p.x, g.origin.y - p.y) >= 3;
      if (g.level) {
        this.onAdjust?.(g.level, moved ? this.point(p, g).v : g.level.price);
      } else if (g.kind === 'flat' || moved || this.pending) {
        const to = this.point(p);
        this.pending = null;
        this.onAnnotate?.({kind:g.kind, from:g.kind === 'flat' ? to : g.from, to});
      } else {
        this.pending = g.from;
      }
    }

    plotLine(series, color, y) {
      const c = this.ctx;
      c.lineWidth = 1.25;
      c.lineJoin = 'round';
      c.beginPath();
      c.strokeStyle = color;
      for (let i = Math.max(0, this.first - 1); i <= Math.min(this.rows.length - 1, this.last + 1); ++i) {
        if (series[i] != null) c.lineTo(this.x(i), y(series[i]));
      }
      c.stroke();
    }

    oscillator() {
      const o = this.below;
      if (!o) return;
      const c = this.ctx, bottom = this.bottom, top = this.divider;
      const height = bottom - top;
      let high = o.hist ? 0 : 100, low = 0;
      for (let i = this.first; i <= this.last; ++i) {
        for (const item of o.lines) {
          const v = item.values[i];
          if (v != null) { high = Math.max(high,v); low = Math.min(low,v); }
        }
        if (o.hist && o.hist[i] != null) {
          high = Math.max(high,o.hist[i]); low = Math.min(low,o.hist[i]);
        }
      }
      if (high === low) { high += 1; low -= 1; }
      const pad = (high - low) * .09;
      high += pad; low -= pad;
      this.oscScale = { high, low };
      const y = v => bottom - height * (v - low) / (high - low);
      c.fillStyle = C.axis;
      c.textAlign = 'left';
      for (const v of o.marks) {
        this.line(0, y(v), this.plot, y(v), '#394656', [3,3]);
        c.fillText(String(v), this.plot + 9, clamp(y(v),top + 9,bottom - 9));
      }
      if (o.hist && height >= 56) {
        const topVal = high - pad, bottomVal = low + pad;
        const fmt = v => Number(v.toPrecision(4)).toString();
        if (y(0) > top + 23) c.fillText(fmt(topVal), this.plot + 9, top + 9, this.width-this.plot-12);
        if (y(0) < bottom - 23) c.fillText(fmt(bottomVal), this.plot + 9, bottom - 9, this.width-this.plot-12);
      }
      c.save();
      c.beginPath();
      c.rect(0, top, this.plot, height);
      c.clip();
      if (o.hist) {
        const width = Math.max(.8, this.step*.64);
        for (let i=this.first;i<=this.last;i++) {
          const v = o.hist[i];
          if (v == null) continue;
          c.fillStyle = v >= 0 ? C.up+'ae' : C.down+'ae';
          c.fillRect(this.x(i) - width/2, y(0), width, y(v)-y(0));
        }
      }
      for (const item of o.lines) this.plotLine(item.values, item.color, y);
      c.restore();
    }

    annotate() {
      const c = this.ctx, rows = this.rows;
      const items = [...(this.shapes||[])];
      if (this.gesture?.kind) items.push(this.gesture);
      else if (this.pending) items.push({kind:this.tool,from:this.pending,to:this.cursor?this.point(this.cursor):this.pending});
      c.save();
      c.beginPath(); c.rect(0,0,this.plot,this.divider); c.clip();
      const color = '#78bdff';
      for (const {kind,from,to} of items) {
        const y = this.y(from.v), v = this.y(to.v);
        if (kind === 'flat') {
          this.line(0,y,this.plot,y,color,[6,3]);
          const label = this.number.format(from.v), width = c.measureText(label).width+10;
          this.label(label,this.plot-width-5,clamp(y,11,this.divider-11),width,'#173450',color);
          continue;
        }
        // Preserve candle anchors when changing the display period.
        const index = t => indexFor(rows, t+1)-1;
        if (Math.max(from.t,to.t)<rows[0][0] || Math.min(from.t,to.t)>=rows.at(-1)[0]+this.ms) continue;
        const x = this.x(index(from.t)), u = this.x(index(to.t));
        c.lineWidth = 1.4;
        c.strokeStyle = color;
        if (kind === 'box') {
          c.fillStyle = '#5cadff1a';
          c.fillRect(x,y,u-x,v-y);
          c.strokeRect(x,y,u-x,v-y);
        } else {
          c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();
        }
        c.fillStyle = color;
        for (const [px,py] of [[x,y],[u,v]]) {
          c.beginPath(); c.arc(px,py,2.5,0,Math.PI*2);c.fill();
        }
      }
      c.restore();
    }

    fills() {
      const c=this.ctx;
      this.grouped = new Map();
      // Several trades on the same bar share glyphs but keep their own price in the legend.
      for (const event of this.points || []) {
        if (event.ts < this.rows[this.first][0] || event.ts >= this.rows[this.last][0] + this.ms) continue;
        const i = indexFor(this.rows, event.ts+1)-1;
        if (i < this.first || i > this.last || event.ts >= this.rows[i][0]+this.ms) continue;
        if (!this.grouped.has(i)) this.grouped.set(i, []);
        this.grouped.get(i).push(event);
      }
      c.save();c.beginPath();c.rect(0,0,this.plot,this.divider);c.clip();
      for (const [i, trades] of this.grouped) {
        const x = this.x(i);
        for (const buy of [true,false]) {
          if (!trades.some(t => t.buy === buy)) continue;
          const color = buy ? C.up : C.down, dir = buy ? 1 : -1;
          const y = clamp(this.y(this.rows[i][buy?3:2])+dir*13,10,this.divider-10);
          c.fillStyle = color;
          c.beginPath();c.moveTo(x,y-dir*11);c.lineTo(x-4,y-dir*6);c.lineTo(x+4,y-dir*6);c.fill();
          c.beginPath();c.roundRect(x-7,y-7,14,14,4);c.fill();
          c.fillStyle = '#0c1621'; c.font=bold; c.textAlign='center';
          c.fillText(buy?'B':'S',x,y+.25);
        }
      }
      c.restore();
    }

    means() {
      this.lastTip = null;
      if (this.compute) {
        const study = this.compute(this.rows, this.config);
        this.overlays = study.overlays;
        this.below = study.below;
        return;
      }
      this.ma7 = average(this.rows, 7);
      this.ma25 = average(this.rows, 25);
      this.overlays = this.showMA ? [{name:'MA7',color:C.fast,values:this.ma7},{name:'MA25',color:C.slow,values:this.ma25}] : [];
    }

    setMA(visible) {
      this.showMA = !!visible;
      this.means();
      this.schedule();
    }

    setLevels(levels) {
      this.levels = (levels || []).filter(l => l && Number(l.price) > 0);
      this.schedule();
    }

    reset() {
      this.pending = this.gesture = null;
      this.auto = true;
      this.follow = true;
      this.cursor = null;
      this.lastTip = null;
      this.layout();
      this.schedule();
    }

    destroy() {
      this.observer.disconnect();
      this.events.abort();
      cancelAnimationFrame(this.frame);
      this.canvas.remove();
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      this.width = this.canvas.clientWidth;
      this.height = this.canvas.clientHeight;
      this.canvas.width = Math.round(this.width * dpr);
      this.canvas.height = Math.round(this.height * dpr);
      this.dpr = dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.textBaseline = 'middle';
      this.ctx.font = font;
      this.sizeAxes();
      this.layout();
      this.schedule();
    }

    sizeAxes() {
      const last = this.rows[this.rows.length - 1];
      this.ctx.font = bold;
      const label = this.number.format(last ? last[4] : 0);
      const axis = Math.max(this.width < 480 ? 53 : 66, Math.ceil(this.ctx.measureText(label).width) + 20);
      this.ctx.font = font;
      this.plot = Math.max(1, this.width - axis);
      this.bottom = this.height - 25;
      this.divider = Math.round(this.bottom * (this.below ? .724 : .825));
    }

    layout() {
      const n = this.rows.length;
      if (!n) return;
      const max = Math.max(18, Math.min(n * 1.075, this.plot / 1.85));
      const initial = clamp(Math.round(this.plot / 7.2), 28, 168);
      this.count = clamp(this.auto || !this.count ? initial : this.count, 12, max);
      this.step = this.plot / this.count;
      const padding = clamp(this.count * .058, 1.7, 8);
      this.home = n - 1 + padding;
      const min = this.count - .5;
      const end = Math.max(min, n - 1 + this.count * .34);
      this.right = clamp(this.follow || !Number.isFinite(this.right) ? this.home : this.right, min, end);
      this.start = this.right - this.count;
      this.first = Math.max(0, Math.ceil(this.start - .5));
      this.last = Math.min(n - 1, Math.floor(this.right + .5));
    }

    zoom(factor, x, target = x) {
      if (!this.rows.length) return;
      x = clamp(x, 0, this.plot);
      const focus = this.start + x / this.step;
      this.auto = false;
      this.follow = false;
      this.count *= factor;
      this.layout();
      this.right = focus + (this.plot - target) / this.step;
      this.layout();
      this.follow = Math.abs(this.home - this.right) < .5;
      this.schedule();
    }

    move(bars) {
      this.follow = false;
      this.right += bars;
      this.layout();
      this.follow = Math.abs(this.right - this.home) < .5;
      this.schedule();
    }

    bindEvents() {
      const el = this.canvas, points = this.pointers;
      const listen = (event, fn) => el.addEventListener(event, fn, { signal: this.events.signal, passive: false });
      function local(e) {
        const rect = el.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
      }
      listen('wheel', e => {
        if (!this.rows.length || e.ctrlKey && e.deltaY === 0) return;
        e.preventDefault();
        if (this.gesture) return;
        const p = local(e);
        const dy = e.deltaY * (e.deltaMode ? 16 : 1);
        if (Math.abs(e.deltaX) > Math.abs(dy)) this.move(e.deltaX / this.step);
        else this.zoom(Math.exp(clamp(dy * .0017, -.38, .38)), p.x);
      });
      listen('dblclick', () => { if (!this.tool) this.reset(); });
      listen('keydown', e => {
        if (!this.rows.length) return;
        if (e.key === 'Escape') { this.pending = this.gesture = null; this.onCancel?.(); this.schedule(); }
        else if (e.key === 'ArrowLeft') this.move(-4);
        else if (e.key === 'ArrowRight') this.move(4);
        else if (e.key === '+' || e.key === '=') this.zoom(.8, this.plot / 2);
        else if (e.key === '-') this.zoom(1.25, this.plot / 2);
        else if (e.key === 'Home') this.reset();
        else return;
        e.preventDefault();
      });
      listen('pointerdown', e => {
        if (e.button !== 0 || !this.rows.length) return;
        el.setPointerCapture(e.pointerId);
        points.set(e.pointerId, local(e));
        if (points.size === 1) this.startGesture(local(e));
        else this.gesture = this.pending = null;
        el.style.cursor = this.gesture?.level ? 'ns-resize' : this.tool ? 'crosshair' : 'grabbing';
        this.cursor = e.pointerType === 'touch' ? local(e) : null;
        this.schedule();
      });
      listen('pointermove', e => {
        if (!this.rows.length) return;
        const p = local(e), prev = points.get(e.pointerId);
        if (!prev) {
          el.style.cursor = !this.tool && this.grip(p) ? 'ns-resize' : 'crosshair';
          this.cursor = p;
          this.schedule();
          return;
        }
        points.set(e.pointerId, p);
        this.cursor = null;
        if (this.gesture) {
          this.gesture.to = this.point(p, this.gesture.level ? this.gesture : this);
          this.schedule();
        } else if (points.size > 1) {
          const other = [...points.values()].find(q => q !== p);
          const width = Math.max(20, Math.abs(other.x - p.x));
          const old = Math.max(20, Math.abs(other.x - prev.x));
          this.zoom(old / width, (prev.x + other.x) / 2, (p.x + other.x) / 2);
        } else {
          if (e.pointerType === 'touch') this.cursor = p;
          this.move((prev.x - p.x) / this.step);
        }
      });
      const end = e => {
        if (this.gesture && points.has(e.pointerId)) {
          if (e.type === 'pointerup') this.endGesture(local(e));
          else this.gesture = null;
        }
        points.delete(e.pointerId);
        if (!points.size) {
          el.style.cursor = 'crosshair';
          this.cursor = e.type === 'pointerup' && e.pointerType === 'mouse' ? local(e) : null;
          this.schedule();
        }
      };
      listen('pointerup', end);
      listen('pointercancel', end);
      listen('pointerleave', e => { if (!points.has(e.pointerId)) end(e); });
    }

    schedule() {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.draw();
      });
    }

    snap(v) { return (Math.round(v * this.dpr - .5) + .5) / this.dpr; }
    x(i) { return (i - this.start) * this.step; }
    y(p) { return this.divider * (this.high - p) / (this.high - this.low); }

    line(x, y, u, v, color, dash = []) {
      const c = this.ctx;
      c.strokeStyle = color;
      c.lineWidth = 1 / this.dpr;
      c.setLineDash(dash);
      c.beginPath();
      c.moveTo(this.snap(x), this.snap(y));
      c.lineTo(this.snap(u), this.snap(v));
      c.stroke();
      c.setLineDash([]);
    }

    label(text, x, y, width, bg, fg, strong = false) {
      const c = this.ctx;
      c.fillStyle = bg;
      c.beginPath();
      c.roundRect(x, y - 9.5, width, 19, 3);
      c.fill();
      c.textAlign = 'center';
      c.fillStyle = fg;
      c.font = strong ? bold : font;
      c.fillText(text, x + width / 2, y, width - 4);
      c.font = font;
    }

    scale() {
      let hi = -Infinity, lo = Infinity, v = 0;
      for (let i = this.first; i <= this.last; ++i) {
        hi = Math.max(hi, this.rows[i][2]);
        lo = Math.min(lo, this.rows[i][3]);
        v = Math.max(v, this.rows[i][5]);
        for (const series of this.overlays || []) {
          const point = series.values[i];
          if (point != null) { hi = Math.max(hi,point); lo = Math.min(lo,point); }
        }
      }
      const span = Math.max(hi - lo, hi * .0003, 6 * 10 ** -this.digits);
      const mid = (hi + lo) / 2;
      this.high = mid + span * .598;
      this.low = mid - span * .598;
      if (this.gesture?.level) {
        this.high = this.gesture.high;
        this.low = this.gesture.low;
      }
      this.volTop = v * 1.13 || 1;
    }

    grid() {
      const c = this.ctx;
      const tick = niceStep((this.high - this.low) / Math.max(2, this.divider / 48), this.digits);
      c.textAlign = 'left';
      c.fillStyle = C.axis;
      for (let k = Math.ceil(this.low / tick); k <= this.high / tick; ++k) {
        const price = k * tick, y = this.y(price);
        if (y < 9 || y > this.divider - 9) continue;
        this.line(0, y, this.plot, y, C.grid);
        c.fillText(this.number.format(price), this.plot + 9, y, this.width - this.plot - 12);
      }
      const spacing = this.ms * 68 / (MIN * this.step);
      const interval = (timeSteps.find(t => t >= spacing) || timeSteps.at(-1)) * MIN;
      const daily = interval >= DAY;
      c.textAlign = 'center';
      let prior = -50, priorBucket;
      for (let i = this.first; i <= this.last; ++i) {
        const x = this.x(i), ts = this.rows[i][0];
        const shift = this.ms >= DAY ? 0 : new Date(ts).getTimezoneOffset() * MIN;
        const bucket = Math.floor((ts - shift) / interval);
        const changed = bucket !== priorBucket;
        priorBucket = bucket;
        if (!changed || x < 22 || x + 16 > this.plot || x - prior < 52) continue;
        this.line(x, 0, x, this.bottom, C.grid);
        c.fillText(timeText(ts, daily, false, this.blindAnchor), x, this.bottom + 12);
        prior = x;
      }
      this.line(this.plot, 0, this.plot, this.bottom, C.border);
      this.line(0, this.divider, this.width, this.divider, C.border);
      this.line(0, this.bottom, this.width, this.bottom, C.border);
      if (!this.below && this.bottom - this.divider > 24) {
        c.textAlign = 'left';
        c.fillText(volumeFormat.format(this.volTop / 1.13), this.plot + 9, this.divider + 12);
        if (this.bottom - this.divider >= 44) c.fillText('0', this.plot + 9, this.bottom - 10);
      }
    }

    candles() {
      const c = this.ctx, unit = 1 / this.dpr;
      const width = Math.max(unit, Math.floor(this.step * .71 * this.dpr) * unit);
      const volHeight = this.bottom - this.divider;
      c.save();
      c.beginPath();
      c.rect(0, 0, this.plot, this.bottom);
      c.clip();
      for (let i = this.first; i <= this.last; ++i) {
        const [, o, h, l, close, vol] = this.rows[i];
        const x = this.snap(this.x(i)), edge = Math.round((x - width / 2) * this.dpr) * unit;
        const top = Math.round(this.y(Math.max(o, close)) * this.dpr) * unit;
        const bottom = Math.round(this.y(Math.min(o, close)) * this.dpr) * unit;
        const col = close >= o ? C.up : C.down;
        c.fillStyle = col;
        const yH = this.y(h), yL = this.y(l);
        const wick = Math.max(unit, .8);
        c.fillRect(x - wick / 2, yH, wick, Math.max(unit, yL - yH));
        c.fillRect(edge, top, width, Math.max(1, bottom - top));
        c.globalAlpha = .56;
        if (!this.below && vol > 0) c.fillRect(edge, this.bottom, width, -Math.max(unit, volHeight * vol / this.volTop));
        c.globalAlpha = 1;
      }
      c.beginPath();
      c.rect(0, 0, this.plot, this.divider);
      c.clip();
      for (const line of this.overlays || []) this.plotLine(line.values,line.color,v=>this.y(v));
      c.restore();
    }

    markers() {
      const c = this.ctx, labels = [];
      this.grips = [];
      const drag = this.gesture;
      for (const level of this.levels) {
        const active = drag?.level && drag.level.id === level.id && drag.level.field === level.field;
        const price = active ? drag.to.v : level.price;
        const y = this.y(price);
        const pinned = y < 1 || y >= this.divider;
        if (pinned && !level.field) continue;
        const color = level.color || C.fast;
        if (!pinned) {
          c.globalAlpha = active ? 1 : .7;
          this.line(0, y, this.plot, y, color, [5,4]);
          c.globalAlpha = 1;
        }
        let labelY = clamp(y,11,this.divider-11);
        const center = labelY;
        for (let i=1;labels.some(h=>Math.abs(h-labelY)<20);i++) {
          if (i > 2*labels.length+2) { labelY = -1; break; }
          labelY = center + Math.ceil(i/2) * (i%2 ? 20 : -20);
          if (labelY < 10 || labelY > this.divider-10) labelY = center;
        }
        if (labelY < 0) continue;
        const prefix = pinned ? (y < 1 ? '↑ ' : '↓ ') : level.field ? '↕ ' : '';
        const text = prefix + level.label + '  ' + this.number.format(price);
        const width = c.measureText(text).width + 14;
        labels.push(labelY);
        this.label(text,6,labelY,width,active?color:'#1c2635',active?'#0c1621':color);
        if (level.field) this.grips.push({level, y:pinned?-999:y, center:labelY, width:width+6});
      }
      const last = this.rows.at(-1), y = this.y(last[4]);
      if (y >= 0 && y <= this.divider) {
        const color = last[4] >= last[1] ? C.up : C.down;
        c.globalAlpha = .72;
        this.line(0, y, this.plot, y, color, [3, 3]);
        c.globalAlpha = 1;
        this.label(this.number.format(last[4]), this.plot, clamp(y, 10, this.divider - 10),
          this.width - this.plot - 2, color, '#0b121c', true);
      }
    }

    guide() {
      const p = this.cursor;
      const visible = p && p.x >= 0 && p.y >= 0 && p.x < this.plot && p.y < this.bottom;
      const i = visible ? clamp(Math.round(this.start + p.x / this.step), 0, this.rows.length - 1) : this.rows.length - 1;
      const row = this.rows[i];
      if (visible) {
        const x = clamp(this.x(i), 0, this.plot);
        const y = p.y;
        this.line(x, 0, x, this.bottom, C.cursor, [4, 4]);
        this.line(0, y, this.plot, y, C.cursor, [4, 4]);
        const date = timeText(row[0], this.ms >= DAY, true, this.blindAnchor);
        const width = this.ctx.measureText(date).width + 16;
        this.label(date, clamp(x - width / 2, 0, this.width - width), this.bottom + 12, width, C.cursorBg, C.white);
        const text = y <= this.divider
          ? this.number.format(this.high - y / this.divider * (this.high - this.low))
          : this.below ? Number((this.oscScale.high - (y-this.divider) / (this.bottom-this.divider) *
              (this.oscScale.high-this.oscScale.low)).toPrecision(5)).toString()
          : volumeFormat.format(this.volTop * (this.bottom - y) / (this.bottom - this.divider));
        this.label(text, this.plot, clamp(y, 10, this.bottom - 10), this.width - this.plot - 2, C.cursorBg, C.white);
      }
      const signature = row.join('/');
      if (signature !== this.lastTip) {
        this.lastTip = signature;
        const metrics = list => (list || []).map(({color, name, values})=>({color,name,value:values[i]}));
        const lower = metrics(this.below?.lines);
        if (this.below?.hist) lower.push({name:'柱',value:this.below.hist[i],color:this.below.hist[i] >= 0 ? C.up : C.down});
        this.onHover(row.slice(), this.ma7?.[i], this.ma25?.[i],
          {overlays:metrics(this.overlays),lower,trades:this.grouped.get(i) || []});
      }
    }

    draw() {
      const st=typeof getComputedStyle==='function'?getComputedStyle(document.documentElement):null;
      for (const [k,css] of Object.entries({base:'surface',grid:'line',axis:'muted',border:'line',up:'up',down:'down'})){
        C[k]=st?.getPropertyValue('--'+css).trim()||C[k];
      }
      const c = this.ctx;
      c.clearRect(0, 0, this.width, this.height);
      if (!this.rows.length || this.plot < 45 || this.height < 72) return;
      c.fillStyle = C.base;
      c.fillRect(0, 0, this.width, this.height);
      this.scale();
      this.grid();
      this.candles();
      this.oscillator();
      this.annotate();
      this.fills();
      this.markers();
      this.guide();
    }
  }

  window.TideChart = TideChart;
})();
