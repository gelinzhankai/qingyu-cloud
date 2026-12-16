// Quiet Sound. The seam of the loop is one revolution of every light,
// cloud, and wave phase. No network resources or independent playback clock.
const period = 11;
const plane = `
  attribute vec2 aPos;
  varying vec2 uv;
  void main() { uv = .5 + .5*aPos; gl_Position = vec4(aPos,0.,1.); }
`;
const ridge = `
  attribute vec3 aPos;
  attribute vec2 aSlope;
  varying vec3 land;
  varying vec3 normal;
  void main() {
    land = aPos;
    normal = normalize(vec3(-aSlope.x, 1., -aSlope.y));
    gl_Position = vec4(aPos.x*2.-1., (aPos.y-.34)/.66*2.-1., 0., 1.);
  }
`;
const common = `
  precision highp float;
  uniform sampler2D detail;
  uniform sampler2D view;
  uniform float t;
  uniform vec2 resolution;
  const float shore = .34;
  const float tau = 6.283185307;
  vec4 cell(vec2 p) { return texture2D(detail, (floor(p)+.5)/256.); }
  vec4 field(vec2 p) {
    vec2 f = fract(p);
    return texture2D(detail,(floor(p) + f*f*(3.-2.*f) + .5)/256.);
  }
  float fog(vec2 p) {
    mat2 r = mat2(1.74,1.11,-1.11,1.74);
    return .55*field(p).r + .28*field(r*p).g + .17*field(r*r*p).b;
  }
  float sq(float v) { return v*v; }
`;
const rock = common + `
  varying vec3 land;
  varying vec3 normal;
  void main() {
    // Moonlit snow rests on flatter shelves. Wind exposes steep strata.
    vec3 n = normalize(normal);
    vec2 p = vec2((land.x-.5)*1.78,land.y-shore) * exp(-1.42*land.z) + vec2(0.,land.z*.095);
    vec4 grit = field(p*vec2(814.,719.)+land.z*27.);
    float vein = fog(vec2(p.x*221.-p.y*92.,p.y*79.+p.x*37.));
    vec4 shaleGrain = field(vec2(p.x*2653.-p.y*963., p.y*1863.+p.x*247.) + land.z*128.);
    float fracture = .61*(grit.r-.5)+.89*(vein-.5)+.265*(shaleGrain.r-.5);
    n = normalize(n+vec3(fracture,(grit.g-.5)*.31,.12*(vein-.5)));
    float sun = max(0.,dot(n,normalize(vec3(-.89,.40,-.12))));
    float ice = smoothstep(.382,.48,land.y+fracture*.094)
              * smoothstep(.29,.58,n.y+fracture*.87);
    vec3 shale = vec3(.009,.023,.052) + vec3(.088,.115,.16)*sun;
    vec3 snow = vec3(.136,.232,.361) + vec3(.667,.67,.589)*pow(sun,.83);
    vec3 col = mix(shale,snow,ice)*(.74+.32*grit.b+.20*vein+.16*(shaleGrain.b-.5));
    float haze = .77*exp(-land.z*5.4) + .095*exp(-36.*(land.y-shore));
    col = mix(col,vec3(.29,.49,.63),haze);
    gl_FragColor = vec4(col,1.);
  }
`;
const sky = common + `
  varying vec2 uv;

  float stars(vec2 p, float density, float extent, float chance) {
    vec2 q = p*density;
    vec4 rnd = cell(q);
    vec2 d = (fract(q)-.13-.74*rnd.xy)/density*resolution.y;
    float r = (.4+.76*rnd.z*rnd.z)*extent*max(1.,resolution.y/735.);
    float light = exp(-dot(d,d)/sq(r));
    return step(chance,rnd.w) * light * (.35+.65*rnd.z)
           * (.85+.15*sin((2.+floor(rnd.b*4.))*t+rnd.w*190.));
  }
  vec3 ribbon(vec2 p, float k) {
    // A ray through an undulating sheet of charged particles. The green
    // lower edge is narrow, the higher violet emission diffuses overhead.
    float h = p.y - shore;
    float x = (p.x-.43) / (1.+.48*h) + .41 + .029*sin(h*6.+k) - .047*h*h;
    float shift = .066*sin(t+1.28*k) + .026*sin(t*2.+3.5*x+k);
    float q = x + shift + k*.67;
    float ripple = field(vec2(q*8.,1.6+.62*cos(t)+k*8.)).g;
    float fold = .055*sin(q*13.7+.6*cos(t))+.027*cos(q*22.+1.1*sin(t+k));
    float base = .413 - .33*x + .067*sin(6.2*q + .78*sin(t+k)) + fold + .046*(ripple-.5) - k*.036;
    float z = h-base;
    float u = q + .018*sin(23.*q+.83*sin(t)) + .006*cos(q*45.+2.*cos(t+k));
    float fibers = .44*field(vec2(u*80.,2.*k+.57*sin(t))).r
                 + .32*field(vec2(u*259.,.67*cos(t)+k*5.)).g
                 + .24*field(vec2(u*33.,.67*sin(t)+k*8.)).b;
    float volume = .26+.93*field(vec2(q*8.+k,2.+.7*cos(t+k))).r;
    float ray = (.48 + .93*sq(fibers)) * volume;
    float green = smoothstep(-.026,.015,z)*exp(-max(z,0.)*9.1);
    float veil = exp(-sq((z-.045)*8.2));
    float top = exp(-sq((z-.162)*7.2))*smoothstep(0.,.15,z);
    vec3 glow = mix(vec3(.04,1.0,.53),vec3(.075,.60,.67),smoothstep(.02,.23,z));
    return glow*(.23*veil+green*(.98+.2*ripple))*ray +
           vec3(.09,.11,.24)*top*ray*.83;
  }

  vec3 night(vec2 p) {
    float h = (p.y-shore)/.66;
    vec2 q = vec2(p.x*1.778,p.y);
    vec3 col = vec3(.002,.021,.075)+vec3(.032,.165,.307)*exp(-2.9*h);
    col += vec3(.22,.34,.39)*exp(-6.8*h);
    float wisp = fog(q*vec2(3.4,6.2)+vec2(.15*sin(t),.09*cos(t)));
    float dust = exp(-sq((p.y+.36*p.x-.91)*5.8))*(.5+.8*wisp);
    col += vec3(.037,.051,.085)*dust + vec3(.014,.022,.04)*wisp;
    float lights = stars(q,86.,.65,.77)*.45 + stars(q,33.,.88,.87)*.77 + stars(q,15.,1.2,.94)*.95;
    col += vec3(.85,.91,1.)*lights*smoothstep(.08,.46,h);
    col += (ribbon(p,0.)*1.05 + ribbon(p,1.)*.7)*(1.-smoothstep(.49,.95,p.x));
    // Cool moonlight through the haze above the far pass.
    vec2 delta = (p-vec2(.429,.526))*vec2(1.778,1.);
    float d = length(delta);
    col += vec3(.18,.23,.26)*exp(-d*14.) + vec3(.48,.46,.32)*exp(-d*58.);
    col = mix(col,vec3(1.,.976,.85),1.-smoothstep(.011,.013,d));
    // A single, short meteor crossing.
    float a = clamp((t-3.9)*2.34,0.,1.);
    vec2 path = vec2(.84-.24*a,.96-.185*a);
    vec2 tail = (p-path)*vec2(1.778,1.);
    float along = dot(tail,vec2(.918,.397));
    float crossAxis = dot(tail,vec2(-.397,.918));
    float spark = exp(-sq(crossAxis*795.)-sq(along*11.))*smoothstep(-.004,.001,along);
    col += vec3(.61,.83,1.)*spark*sq(sin(3.14159*a));
    return col;
  }

  void main() {
    vec2 p = vec2(uv.x,shore+uv.y*.66);
    vec4 mountain = texture2D(view,uv);
    vec3 col = mountain.rgb;
    if (mountain.a < .999) col += (1.-mountain.a)*night(p);
    float skyLight = .53+.36*sin(p.x*9.+t)+.11*cos(p.x*23.-t*2.);
    col += mountain.a*col*vec3(.035,.23,.145)*skyLight;
    if (p.y < .477) {
      float side = pow(abs(2.*p.x-1.),3.);
      float treeline = shore+.003+side*(.055+.049*fog(vec2(p.x*11.,2.)))
                + .006*field(vec2(p.x*67.,2.)).r;
      float canopy = (.002+.011*side)*field(vec2(p.x*612.,5.)).b;
      float forest = 1.-smoothstep(treeline+canopy-.001,treeline+canopy+.001,p.y);
      col = mix(col,vec3(.008,.029,.064)+.025*side*skyLight,forest);
      float towns = exp(-sq((p.x-.274)*16.)) + 1.13*exp(-sq((p.x-.783)*22.));
      vec4 seed = cell(vec2(p.x*242.,11.));
      vec2 pixel = vec2((fract(p.x*242.)-.5)/136.,p.y-shore-.003-.007*seed.g);
      float light = smoothstep(.22,.66,seed.r)*exp(-dot(pixel,pixel)*214000.)*towns;
      col += vec3(1.42,.924,.43)*light + vec3(.195,.109,.045)*towns*exp(-sq((p.y-shore)*80.));
    }
    gl_FragColor = vec4(col,1.);
  }
`;
const lake = common + `
  varying vec2 uv;
  void main() {
    vec2 p = uv;
    p.x = .5 + (p.x-.5)*.974 + .011*sin(t);
    vec3 col;
    if (p.y >= shore) {
      col = texture2D(view,vec2(p.x,(p.y-shore)/.66)).rgb;
    } else {
      // Project a screen ray onto the water. Swell and shorter capillary
      // waves move at different rates and perturb the reflected ray.
      float z = (shore-p.y)/shore;
      vec2 hit = vec2((p.x-.5)*1.778,1.)/(z+.071);
      vec2 tide = vec2(sin(t),cos(t));
      vec2 longWave = field(hit*vec2(3.7,31.)+tide*1.17).rg-.5;
      vec2 chop = field(hit*vec2(10.,70.)+vec2(-tide.y,tide.x)*2.43).gb-.5;
      float swell = sin(hit.y*41.+1.4*sin(hit.x*5.5+t)+t*2.);
      float slope = .56*longWave.x+.53*chop.y+.12*swell;
      vec2 normal = vec2(.009*(longWave.y+.7*chop.x),.078*slope)*z;
      vec2 reflected = vec2(p.x,(shore-p.y)/.66)+normal;
      float spread = .0025+.003*z;
      col = texture2D(view,reflected).rgb*.62
          + texture2D(view,reflected+vec2(0.,spread)).rgb*.19
          + texture2D(view,reflected-vec2(0.,spread)).rgb*.19;
      col *= vec3(.73,.95,.92)*(1.-.27*z);
      col += vec3(.007,.026,.052) + vec3(.039,.067,.094)*max(slope,0.);
      float glint = exp(-sq((p.x-.429)*31.)/(z+.035));
      col += vec3(.46,.44,.37)*glint*pow(max(0.,slope+.46),5.)*smoothstep(.24,.8,z);
    }
    float grain = cell(gl_FragCoord.xy).g-.5;
    vec2 edge = (uv-.5)*vec2(1.,.94);
    col *= 1.065-.54*dot(edge,edge);
    gl_FragColor = vec4(col+grain*.007,1.);
  }
`;

function noiseTable() {
  const bytes = new Uint8Array(256 * 256 * 4);
  let state = 194503;
  for (let i = 0; i < bytes.length; ++i) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    bytes[i] = state & 255;
  }
  return bytes;
}

// Sample a perspective grid of mountain ridges from far to near. Heights
// are projected here, but the two gradients are world-space derivatives.
function terrain(bytes) {
  const peaks = [
    [.02,.24,.158,.17,.16],[.085,.275,.194,.108,.21],
    [.168,.37,.231,.124,.19],[.212,.348,.209,.12,.21],
    [.278,.29,.145,.148,.21],[.324,.165,.114,.122,.139],
    [.42,.16,.093,.113,.14],[.473,.185,.121,.13,.16],
    [.535,.215,.148,.124,.175],[.607,.22,.167,.128,.214],
    [.651,.32,.22,.117,.209],[.704,.355,.29,.153,.242],
    [.756,.326,.233,.154,.24],[.838,.215,.17,.119,.154],
    [.927,.37,.204,.167,.208],[.982,.29,.163,.172,.154],
    [-.036,.69,.151,.345,.266],[1.046,.676,.175,.34,.264]
  ];
  const value = (x,z) => bytes[4*((x & 255) + ((z & 255) << 8))] / 127.5 - 1;
  function noise(x,z) {
    const i = Math.floor(x), j = Math.floor(z);
    const a = x-i, b = z-j, dx = a*a*(3-2*a), dz = b*b*(3-2*b);
    return (1-dz)*((1-dx)*value(i,j)+dx*value(i+1,j)) +
           dz*((1-dx)*value(i,j+1)+dx*value(i+1,j+1));
  }
  function height(u,d) {
    const x = u + .026*noise(u*8,d*4) + .007*noise(21*u,14*d);
    const z = d + .024*noise(14*u+42,d*7);
    let h = 0;
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i], dx = (x-p[0])/p[3], dz = (z-p[1])/p[4];
      h = Math.max(h,p[2]*(1-Math.sqrt(dx*dx+dz*dz)));
    }
    if (!h) return .336;
    let scale = 16, amplitude = .041, rough = 0;
    for (let o = 0; o < 5; o++) {
      const r = noise((x+.23*z)*scale,(d-.3*x)*scale*.54);
      rough += amplitude*(.44 - Math.abs(r));
      scale *= 2.14; amplitude *= .54;
    }
    return .336 + h + rough*Math.min(1,h*22);
  }
  const width = 466, depth = 132, stride = width+1;
  const vertices = new Float32Array(stride*(depth+1)*5);
  const indices = new Uint16Array(width*depth*6);
  let cursor = 0;
  for (let j=0; j<=depth; j++) {
    for (let i=0; i<=width; i++) {
      const idx = j*stride+i, k = idx*5, u = i/width, d = j/depth;
      vertices[k] = u; vertices[k+1] = height(u,d); vertices[k+2] = d;
      if (i===width || j===depth) continue;
      indices[cursor++] = idx; indices[cursor++] = idx+1; indices[cursor++] = idx+stride;
      indices[cursor++] = idx+1; indices[cursor++] = idx+stride+1; indices[cursor++] = idx+stride;
    }
  }
  const sample = (i,j) => vertices[(j*stride+i)*5+1];
  for (let j=0; j<=depth; j++) {
    const before = Math.max(0,j-1), after = Math.min(depth,j+1);
    for (let i=0; i<=width; i++) {
      const k = (j*stride+i)*5, left = Math.max(0,i-1), right = Math.min(width,i+1);
      const dx = (sample(right,j)-sample(left,j))*width/(right-left);
      const dz = (sample(i,after)-sample(i,before))*depth/(after-before);
      vertices[k+3] = dx/1.778;
      vertices[k+4] = sample(i,j)-.34 - dz/1.42 - (i/width-.5)*dx;
    }
  }
  return { vertices,indices };
}

function renderer(gl) {
  const owned = [];
  function own(kind, ...args) {
    const obj = gl['create'+kind](...args);
    if (!obj) throw Error(kind);
    owned.push(() => gl['delete'+kind](obj));
    return obj;
  }
  function dispose() {
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    while (owned.length) owned.pop()();
  }
  function shader(type,src) {
    const handle = own('Shader',type);
    gl.shaderSource(handle,src);
    gl.compileShader(handle);
    return handle;
  }
  function link(vs,fs) {
    const prg = own('Program');
    gl.attachShader(prg,shader(gl.VERTEX_SHADER,vs));
    gl.attachShader(prg,shader(gl.FRAGMENT_SHADER,fs));
    gl.bindAttribLocation(prg,0,'aPos');
    gl.bindAttribLocation(prg,1,'aSlope');
    gl.linkProgram(prg);
    if (!gl.getProgramParameter(prg,gl.LINK_STATUS)) throw Error('Scene shader');
    gl.useProgram(prg);
    gl.uniform1i(gl.getUniformLocation(prg,'detail'),0);
    gl.uniform1i(gl.getUniformLocation(prg,'view'),1);
    return { prg,clock:gl.getUniformLocation(prg,'t'),resolution:gl.getUniformLocation(prg,'resolution') };
  }
  function buffer(type,data) {
    const buf = own('Buffer');
    gl.bindBuffer(type,buf);
    gl.bufferData(type,data,gl.STATIC_DRAW);
    return buf;
  }
  function texture(wrap) {
    const tex = own('Texture'), target = gl.TEXTURE_2D;
    gl.bindTexture(target,tex);
    gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(target,gl.TEXTURE_WRAP_S,wrap);
    gl.texParameteri(target,gl.TEXTURE_WRAP_T,wrap);
    return tex;
  }
  try {
    const mountains = link(ridge,rock);
    const atmosphere = link(plane,sky);
    const water = link(plane,lake);
    const table = noiseTable(), grid = terrain(table);
    const screen = buffer(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]));
    const positions = buffer(gl.ARRAY_BUFFER,grid.vertices);
    const order = buffer(gl.ELEMENT_ARRAY_BUFFER,grid.indices);
    const count = grid.indices.length;
    gl.activeTexture(gl.TEXTURE0);
    texture(gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,table);
    gl.activeTexture(gl.TEXTURE1);
    const land = texture(gl.CLAMP_TO_EDGE), scene = texture(gl.CLAMP_TO_EDGE);
    const surface = own('Framebuffer');
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.enableVertexAttribArray(0);
    let width = 0, height = 0, above = 0;
    function target(tex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,surface);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
      gl.viewport(0,0,width,above);
    }
    function resize(w,h) {
      width = w; height = h;
      above = Math.round(height*.66);
      gl.canvas.width = width; gl.canvas.height = height;
      for (const tex of [scene,land]) {
        gl.bindTexture(gl.TEXTURE_2D,tex);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,above,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      }
      gl.bindTexture(gl.TEXTURE_2D,null);
      target(land);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Landscape surface');
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(mountains.prg);
      gl.bindBuffer(gl.ARRAY_BUFFER,positions);
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,20,0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1,2,gl.FLOAT,false,20,12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,order);
      gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,0);
      gl.disableVertexAttribArray(1);
      gl.bindBuffer(gl.ARRAY_BUFFER,screen);
      gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
    }
    function paint(program,tex,phase) {
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.useProgram(program.prg);
      gl.uniform1f(program.clock,phase);
      gl.uniform2f(program.resolution,width,height);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    function draw(w,h,phase) {
      if (width!==w || height!==h) resize(w,h);
      target(scene);
      paint(atmosphere,land,phase);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.viewport(0,0,width,height);
      paint(water,scene,phase);
    }
    return { draw,dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function qyCinema(canvas) {
  const original = canvas.style.visibility;
  let gl = null, film = null, closed = false, failed = false;
  let lastTime = 0, lastQuality = false, limit = 3840;
  function clear() {
    if (film) film.dispose();
    film = null;
    if (gl && !gl.isContextLost()) {
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }
  function lost(event) {
    event.preventDefault();
    film = null;
    failed = true;
    canvas.style.visibility = 'hidden';
  }
  function restored() {
    failed = false;
    draw(lastTime,lastQuality);
  }
  function draw(seconds,highQuality) {
    if (closed) return false;
    lastTime = Number.isFinite(seconds) ? seconds : 0;
    lastQuality = !!highQuality;
    if (failed) return false;
    try {
      gl ||= canvas.getContext('webgl',{
        alpha:true, antialias:false, depth:false, stencil:false, premultipliedAlpha:false
      });
      if (!gl || gl.isContextLost()) throw Error('No graphics context');
      if (!film) {
        film = renderer(gl);
        limit = Math.min(3840,gl.getParameter(gl.MAX_TEXTURE_SIZE) || 3840,
          gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 3840);
      }
      const scale = Math.max(lastQuality ? 2 : 1,window.devicePixelRatio || 1);
      const pixels = (canvas.clientWidth || 640)*scale;
      const width = Math.min(limit,Math.max(192,Math.ceil(pixels/16)*16));
      const phase = ((lastTime%period)+period)%period / period * Math.PI * 2;
      film.draw(width,width*9/16,phase);
      canvas.style.visibility = original;
      return true;
    } catch {
      failed = true;
      canvas.style.visibility = 'hidden';
      clear();
      return false;
    }
  }
  function destroy() {
    if (closed) return;
    closed = true;
    canvas.removeEventListener('webglcontextlost',lost);
    canvas.removeEventListener('webglcontextrestored',restored);
    clear();
    canvas.style.visibility = original;
  }
  canvas.addEventListener('webglcontextlost',lost);
  canvas.addEventListener('webglcontextrestored',restored);
  return { draw,destroy };
}
