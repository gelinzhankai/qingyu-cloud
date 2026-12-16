// Coordinates on the 1254 px illustrations. Each hinge crosses the paper
// from one free edge to another. The other cuts run through transparent air.
const size = 1254, rad = Math.PI / 180;
const { sin, cos, exp, min, max } = Math;
const topA = [530,595], topB = [825,240];
const lowA = [661,788], lowB = [1110,590];
const aftA = [551,690], aftB = [598,827];
const body = { points: [
  topA, topB, [825,0], [size,0], [size,590], lowB, lowA, [580,870],
  aftB, aftA, [0,690], [0,595]
] };

function hinge(a, b, angle, side, points) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  const x = -dy / length, y = dx / length;
  return { x, y, origin: a[0] * x + a[1] * y, angle: angle * rad, side, points };
}
const far = hinge(topA, topB, 14, 1, [topA,topB,[825,0],[0,0],[0,595]]);
const near = hinge(lowA, lowB, 29, -1, [
  lowA, lowB, [size,590], [size,size], [370,size], [370,1080], [580,870]
]);
const tail = hinge(aftA, aftB, 9, -1, [
  aftA, aftB, [580,870], [370,1080], [370,size], [0,size], [0,690]
]);

// Orthographic projection of a rigid plane rotated around its paper fold.
// The initial dihedral is already present in the source illustration. Undo
// that foreshortening before projecting, so the neutral pose is pixel-aligned.
function project(ctx, img, scale, px, py, pitch, yaw, roll, upper, lower, aft) {
  const cr = cos(roll), sr = sin(roll), cy = cos(yaw), sy = sin(yaw);
  const cp = cos(pitch), sp = sin(pitch);
  const xx = cr * cy, xy = cr * sy * sp - sr * cp, xz = cr * sy * cp + sr * sp;
  const yx = sr * cy, yy = sr * sy * sp + cr * cp, yz = sr * sy * cp - cr * sp;
  const tx = 738 + px - xx * 738 - xy * 568;
  const ty = 568 + py - yx * 738 - yy * 568;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  function face(panel, delta = 0) {
    const { x = 0, y = 0, origin = 0, side = 0, points } = panel;
    let gx = 0, gy = 0;
    if (side) {
      const theta = panel.angle + delta * rad;
      const span = cos(theta) / cos(panel.angle) - 1;
      const depth = sin(theta) / cos(panel.angle);
      gx = span * (x * xx + y * xy) + depth * xz;
      gy = span * (x * yx + y * yy) + depth * yz;
    }
    ctx.save();
    ctx.setTransform(
      scale * (xx + gx*x), scale * (yx + gy*x), scale * (xy + gx*y),
      scale * (yy + gy*y), scale * (tx - gx*origin), scale * (ty - gy*origin)
    );
    // Leave enough underlap for antialiasing even at peak foreshortening.
    const edge = side * 2.35 / scale;
    ctx.beginPath();
    for (const [u, v] of points) ctx.lineTo(u + x * edge, v + y * edge);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img, 0, 0, size, size);
    if (Math.abs(delta) > 2) {
      // Grazing light varies only on the paper, keeping transparent edges.
      ctx.globalCompositeOperation = 'source-atop';
      ctx.globalAlpha = (Math.abs(delta) - 2) * 0.004;
      ctx.fillStyle = delta > 0 ? '#344872' : '#ffffff';
      ctx.fillRect(0, 0, size, size);
    }
    ctx.restore();
  }
  face(far, upper);
  face(tail, aft);
  face(near, lower);
  face(body);
}

function swell(time, start, peak, end) {
  const x = max(0, min((time - start) / (peak - start), (end - time) / (end - peak)));
  return x * x * (3 - 2 * x);
}

function smooth(value) {
  const u = min(1, max(0, value));
  return u * u * (3 - 2 * u);
}

// A faster power stroke followed by a slower, loaded recovery.
const beat = phase => .86 * sin(phase) + .14 * sin(2 * phase + .38);

export function paperFlight(button) {
  const img = button.querySelector('img.paper');
  const canvas = document.createElement('canvas');
  const shadow = document.createElement('span');
  const ctx = canvas.getContext('2d', { alpha: true });
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const connection = navigator.connection;
  const opacity = img.style.opacity;
  let disposed = false, inView = true, away = false, lost = false;
  let raf = 0, last = 0, active = 0, t = 0, release = -3;
  let mx = 0, my = 0, held = 0, x = 0, y = 0, press = 0, wind = 0, gust = 0;
  let route = 0, heading = 1, speed = 0, coast = 0;
  let distance = 0, power = 0, bank = 0, phase = 0;
  const cleanups = [];

  shadow.setAttribute('aria-hidden', 'true');
  shadow.className = 'flight-shadow';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.hidden = true;
  button.prepend(shadow);
  button.append(canvas);

  function listen(target, event, callback) {
    target.addEventListener(event, callback, { passive: true });
    cleanups.push(() => target.removeEventListener(event, callback));
  }
  function original() {
    img.style.opacity = opacity;
    canvas.hidden = true;
    shadow.style.transform = '';
    shadow.style.opacity = route && !disposed ? String(1 - smooth(route * 3)) : '';
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = last = 0;
  }
  function sync() {
    if (disposed) return;
    if (!ctx || lost || reduce.matches) {
      stop();
      mx = my = x = y = held = press = wind = gust = active = 0;
      route = speed = coast = distance = power = bank = phase = 0;
      release = t - 3;
      original();
      return;
    }
    if (connection?.saveData && !active) {
      stop();
      if (!mx && !my && !held) original();
      return;
    }
    if (away || document.hidden || !inView) {
      // Do not replay an old stroke when re-entering from the other side.
      speed = coast = power = bank = phase = 0;
      distance = route;
      stop();
      return;
    }
    if ((!active && route === 1) || !img.complete || !img.naturalWidth) {
      stop();
      return;
    }
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function resize() {
    // A parent transform can shrink the bird to a point while it travels.
    // Keep its full untransformed resolution ready for the return.
    const width = button.clientWidth || button.getBoundingClientRect().width;
    if (!width || !ctx || disposed) return;
    const target = min(size, max(320, Math.round(width * max(1.5, window.devicePixelRatio || 1))));
    if (target !== canvas.width) {
      original();
      canvas.width = canvas.height = target;
      ctx.imageSmoothingQuality = 'medium';
    }
    sync();
  }
  function wake(duration = 0.8) {
    if (disposed || reduce.matches) return;
    active = max(active, duration);
    sync();
  }
  function frame(now) {
    raf = 0;
    if (disposed || !button.isConnected) return;
    const elapsed = last ? (now - last) / 1000 : 1 / 60;
    const rate = active && distance < .82 ? 60 : 30;
    if (last && elapsed < 1 / rate - 0.001) {
      sync();
      return;
    }
    const dt = min(0.05, elapsed);
    last = now;
    t += dt;
    active = max(0, active - dt);
    const follow = 1 - exp(-dt * 8);
    x += (mx - x) * follow;
    y += (my - y) * follow;
    press += (held - press) * (1 - exp(-dt * 17));
    gust += (wind - gust) * follow;
    wind *= exp(-dt * 4);

    // Use elapsed time, never wheel deltas, for the wing cycle. Signed bank
    // and unsigned effort have distinct damping so a reversal crosses level
    // flight without reversing the wing beat or snapping the camera.
    coast = max(0, coast - dt);
    distance += (route - distance) * (1 - exp(-dt * 19));
    const demand = coast ? speed * smooth(route / .13) : 0;
    power += (demand - power) * (1 - exp(-dt * (demand > power ? 15 : 9)));
    bank += (heading * demand - bank) * (1 - exp(-dt * 10));
    if (power > .001) phase += dt * (8.4 + power*5.4 + bank*2.4);
    else power = phase = bank = 0;
    const arc = sin(Math.PI * distance);
    const trim = 1 - .9 * power;
    const impulse = power * beat(phase);
    const heave = power * beat(phase - .92);

    // A short downstroke carries the body upward. The nearer wing and tail
    // recover slightly later, then the bird settles back into its glide.
    const age = t - release;
    const lift = swell(age, 0, .42, 1.32) - .09 * swell(age, 1.04, 1.33, 1.72);
    const stroke = a => -swell(a, 0, .20, .5) + .70 * swell(a, .27, .63, 1.08)
      - .14 * swell(a, .85, 1.1, 1.43);
    const air = connection?.saveData ? 0 : 1;
    const ripple = air * (.9 * sin(1.54*t) + .43 * sin(2.27*t));
    const drift = air * (6 * sin(1.19*t) + 2.8 * sin(.69*t));
    // Limit accumulated deflection when the plan control repeats rapidly.
    const slip = .68 * Math.tanh(gust / .68);
    const px = trim * (air * 4 * sin(.86*t) + x*8.5 + lift*14 + slip*15.5) + 3.2*impulse;
    const py = trim * (drift + y*6 + press*10 - lift*27 - Math.abs(slip)*9) - 5.2*heave;
    const pitch = rad * (trim * (y*1.6 + lift*.7 + press*.6) + 3.4*bank + 1.4*heave);
    const yaw = rad * (trim * (x*2.1 + slip*1.6) - bank*(3.3 + 2.1*arc) + 1.2*impulse);
    const angle = .42*air*sin(.92*t) + .82*y - .35*x - 1.5*lift + .5*press + 1.7*slip;
    const roll = rad * (trim*angle - bank*(2.2 + 1.15*arc) + .85*heave);
    const upper = trim * (-ripple - 6.2*stroke(age) + 2.4*press + 3.3*slip)
      + 14.6*impulse + 2*power + 2.4*bank;
    const lower = trim * (ripple + 7.8*stroke(age-.045) - 2.8*press - 4.1*slip)
      + power*(1.4 - 18.4*beat(phase - .32)) - 1.8*bank;
    const aft = trim * (air*.7*sin(1.27*t-.7) - 2.1*stroke(age-.12) + .85*y - 1.8*slip)
      + 3.8*power*beat(phase - 1.22) - 2*bank;

    try {
      project(ctx, img, canvas.width / size, px, py, pitch, yaw, roll, upper, lower, aft);
    } catch {
      lost = true;
      original();
      return;
    }
    if (canvas.hidden) {
      canvas.hidden = false;
      img.style.opacity = '0';
    }
    shadow.style.transform = `translateX(${px / size * 120}%) scale(${1 + py*.003},${1 + py*.004})`;
    shadow.style.opacity = String(min(1, .91 + py*.009) * (1 - smooth(distance * 3)));
    sync();
  }

  function point(e) {
    if (e.pointerType === 'touch' || e.isPrimary === false || reduce.matches) return;
    const r = button.getBoundingClientRect();
    if (!r.width || !r.height) return;
    mx = max(-1, min(1, (e.clientX - r.left) * 2 / r.width - 1));
    my = max(-1, min(1, (e.clientY - r.top) * 2 / r.height - 1));
    wake();
  }
  function relax() {
    mx = my = held = 0;
    wake();
  }
  function down() {
    if (!reduce.matches) { held = 1; wake(); }
  }
  function up() {
    if (held) { held = 0; wake(); }
  }
  function activate() {
    up();
    if (reduce.matches || t - release < 1.45) return;
    release = t;
    wake(1.8);
  }
  function pulse(direction = 1) {
    if (disposed || reduce.matches) return;
    wind = direction < 0 ? -1 : 1;
    wake(1.7);
  }
  function navigate(progress, direction = 1, velocity = 0) {
    if (disposed || reduce.matches || !ctx || lost) return;
    const next = min(1, max(0, Number(progress) || 0));
    const input = next ? min(1, max(0, Number(velocity) || 0)) : 0;
    if (route === next && !input && !speed) return;
    route = next;
    heading = direction < 0 ? -1 : 1;
    speed = Math.sqrt(input);
    coast = speed ? .105 : 0;
    active = max(active, .95);
    if (!raf) sync();
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    stop();
    for (const remove of cleanups) remove();
    original();
    canvas.remove();
    shadow.remove();
  }

  listen(button, 'pointermove', point);
  listen(button, 'pointerenter', point);
  listen(button, 'pointerleave', relax);
  listen(button, 'pointercancel', relax);
  listen(button, 'pointerdown', e => { if (e.button === 0 && e.isPrimary !== false) down(); });
  listen(button, 'pointerup', up);
  listen(button, 'keydown', e => { if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) down(); });
  listen(button, 'keyup', up);
  listen(button, 'blur', relax);
  listen(button, 'click', activate); // Native button activation also covers Space and Enter.
  listen(img, 'load', resize);
  listen(window, 'resize', resize);
  listen(window, 'blur', relax);
  listen(window, 'pagehide', () => { away = true; sync(); });
  listen(window, 'pageshow', () => { away = false; resize(); });
  listen(document, 'visibilitychange', sync);
  listen(canvas, 'contextlost', () => { lost = true; sync(); });
  listen(canvas, 'contextrestored', () => { lost = false; resize(); });
  if (connection?.addEventListener) listen(connection, 'change', sync);
  if (reduce.addEventListener) listen(reduce, 'change', sync);
  else { reduce.addListener(sync); cleanups.push(() => reduce.removeListener(sync)); }
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(resize);
    observer.observe(button);
    cleanups.push(() => observer.disconnect());
  }
  if (window.IntersectionObserver) {
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; sync(); });
    observer.observe(button);
    cleanups.push(() => observer.disconnect());
  }
  resize();
  return { pulse, navigate, destroy };
}
