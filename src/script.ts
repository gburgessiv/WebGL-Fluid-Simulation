/*
MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

'use strict';

// Simulation section

type WebGLContext = WebGL2RenderingContext | WebGLRenderingContext;
type UniformMap = Record<string, WebGLUniformLocation | null>;

interface RGBColor {
    r: number;
    g: number;
    b: number;
}

interface TextureFormat {
    internalFormat: number;
    format: number;
}

interface WebGLExtensions {
    formatRGBA: TextureFormat;
    formatRG: TextureFormat;
    formatR: TextureFormat;
    halfFloatTexType: number;
    supportLinearFiltering: OES_texture_float_linear | OES_texture_half_float_linear | null;
}

interface FBO {
    texture: WebGLTexture | null;
    fbo: WebGLFramebuffer | null;
    width: number;
    height: number;
    texelSizeX: number;
    texelSizeY: number;
    attach(id: number): number;
}

interface DoubleFBO {
    width: number;
    height: number;
    texelSizeX: number;
    texelSizeY: number;
    read: FBO;
    write: FBO;
    swap(): void;
}

interface Framebuffers {
    dye: DoubleFBO;
    velocity: DoubleFBO;
    divergence: FBO;
    curl: FBO;
    pressure: DoubleFBO;
    bloom: FBO;
    bloomFramebuffers: FBO[];
    sunrays: FBO;
    sunraysTemp: FBO;
}

interface DitheringTexture {
    texture: WebGLTexture | null;
    width: number;
    height: number;
    attach(id: number): number;
}

class Pointer {
    id = -1;
    texcoordX = 0;
    texcoordY = 0;
    prevTexcoordX = 0;
    prevTexcoordY = 0;
    deltaX = 0;
    deltaY = 0;
    down = false;
    moved = false;
    color: RGBColor = { r: 0, g: 0, b: 0 };
}

interface StrokePoint {
    x: number;
    y: number;
}

interface StrokeOptions {
    duration: number;
    hue: number;
    hueSpeed: number;
    forceScale: number;
    gain: number;
    sample(u: number, out: StrokePoint): void;
}

interface Stroke extends StrokeOptions {
    elapsed: number;
    prevX: number;
    prevY: number;
}

interface DragBurstArcOptions {
    name: string;
    durationRange: [number, number];
    countRange: [number, number];
    strokeDuration: [number, number];
    distRange: [number, number];
    forceScale: number;
    gain: number;
    staggerRange: [number, number];
    restRange: [number, number];
    makePalette(count: number): number[];
}

interface ActiveArc {
    isBusy(): boolean;
    step(): number;
}

interface ArcDef {
    name: string;
    durationRange: [number, number];
    create(): ActiveArc;
}

interface ContinuousArcInstance {
    arc: ActiveArc;
    remaining: number;
    cooldown: number;
}

const canvas = document.getElementsByTagName('canvas')[0];
resizeCanvas();

let config = {
    SIM_RESOLUTION: 128,
    DYE_RESOLUTION: 1024,
    CAPTURE_RESOLUTION: 512,
    DENSITY_DISSIPATION: 1,
    VELOCITY_DISSIPATION: 0.2,
    PRESSURE: 0.8,
    PRESSURE_ITERATIONS: 20,
    CURL: 30,
    SPLAT_RADIUS: 0.25,
    SPLAT_FORCE: 6000,
    MAX_BRIGHTNESS: 0.88,
    SHADING: true,
    COLORFUL: true,
    COLOR_UPDATE_SPEED: 10,
    PAUSED: false,
    CONTINUOUS_RANDOM_SPLATS: false,
    BACK_COLOR: { r: 0, g: 0, b: 0 },
    TRANSPARENT: false,
    BLOOM: true,
    BLOOM_ITERATIONS: 8,
    BLOOM_RESOLUTION: 256,
    BLOOM_INTENSITY: 0.8,
    BLOOM_THRESHOLD: 0.6,
    BLOOM_SOFT_KNEE: 0.7,
    SUNRAYS: true,
    SUNRAYS_RESOLUTION: 196,
    SUNRAYS_WEIGHT: 1.0,
};

let pointers: Pointer[] = [];
let splatStack: number[] = [];
let continuousArc: ContinuousArcInstance | null = null;
let continuousArcHandoffTimer = 0.0;
let lastContinuousArcIndex = -1;
let activeStrokes: Stroke[] = [];
pointers.push(new Pointer());

const { gl, ext } = getWebGLContext(canvas);

if (isMobile()) {
    config.DYE_RESOLUTION = 512;
}
if (!ext.supportLinearFiltering) {
    config.DYE_RESOLUTION = 512;
    config.SHADING = false;
    config.BLOOM = false;
    config.SUNRAYS = false;
}

function getWebGLContext (canvas: HTMLCanvasElement): { gl: WebGLContext; ext: WebGLExtensions } {
    const params: WebGLContextAttributes = { alpha: true, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false };

    const gl2 = canvas.getContext('webgl2', params);
    let gl: WebGLContext;
    let halfFloatTexType: number;
    let supportLinearFiltering: OES_texture_float_linear | OES_texture_half_float_linear | null;
    let formatRGBA: TextureFormat | null;
    let formatRG: TextureFormat | null;
    let formatR: TextureFormat | null;

    if (gl2 != null) {
        gl = gl2;
        gl2.getExtension('EXT_color_buffer_float');
        supportLinearFiltering = gl2.getExtension('OES_texture_float_linear');

        halfFloatTexType = gl2.HALF_FLOAT;
        formatRGBA = getSupportedFormat(gl2, gl2.RGBA16F, gl2.RGBA, halfFloatTexType);
        formatRG = getSupportedFormat(gl2, gl2.RG16F, gl2.RG, halfFloatTexType);
        formatR = getSupportedFormat(gl2, gl2.R16F, gl2.RED, halfFloatTexType);
    } else {
        const gl1 = canvas.getContext('webgl', params) ||
            (canvas.getContext('experimental-webgl', params) as WebGLRenderingContext | null);
        if (gl1 == null)
            throw new Error('WebGL is not supported');

        gl = gl1;
        const halfFloat = gl1.getExtension('OES_texture_half_float');
        if (halfFloat == null)
            throw new Error('OES_texture_half_float extension is not supported');

        supportLinearFiltering = gl1.getExtension('OES_texture_half_float_linear');

        halfFloatTexType = halfFloat.HALF_FLOAT_OES;
        const rgbaFormat = supportRenderTextureFormat(gl1, gl1.RGBA, gl1.RGBA, halfFloatTexType)
            ? { internalFormat: gl1.RGBA, format: gl1.RGBA }
            : null;
        formatRGBA = rgbaFormat;
        formatRG = rgbaFormat;
        formatR = rgbaFormat;
    }

    gl.clearColor(0.0, 0.0, 0.0, 1.0);

    if (formatRGBA == null || formatRG == null || formatR == null)
        throw new Error('Required WebGL render texture formats are not supported');

    return {
        gl,
        ext: {
            formatRGBA,
            formatRG,
            formatR,
            halfFloatTexType,
            supportLinearFiltering
        }
    };
}

function getSupportedFormat (gl: WebGL2RenderingContext, internalFormat: number, format: number, type: number): TextureFormat | null
{
    if (!supportRenderTextureFormat(gl, internalFormat, format, type))
    {
        switch (internalFormat)
        {
            case gl.R16F:
                return getSupportedFormat(gl, gl.RG16F, gl.RG, type);
            case gl.RG16F:
                return getSupportedFormat(gl, gl.RGBA16F, gl.RGBA, type);
            default:
                return null;
        }
    }

    return {
        internalFormat,
        format
    };
}

function supportRenderTextureFormat (gl: WebGLContext, internalFormat: number, format: number, type: number): boolean {
    let texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);

    let fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    let status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    return status == gl.FRAMEBUFFER_COMPLETE;
}

function startGUI () {
    var gui = new dat.GUI({ width: 300 });
    gui.add(config, 'DYE_RESOLUTION', { 'high': 1024, 'medium': 512, 'low': 256, 'very low': 128 }).name('quality').onFinishChange(initFramebuffers);
    gui.add(config, 'SIM_RESOLUTION', { '32': 32, '64': 64, '128': 128, '256': 256 }).name('sim resolution').onFinishChange(initFramebuffers);
    gui.add(config, 'DENSITY_DISSIPATION', 0, 4.0).name('density diffusion');
    gui.add(config, 'VELOCITY_DISSIPATION', 0, 4.0).name('velocity diffusion');
    gui.add(config, 'PRESSURE', 0.0, 1.0).name('pressure');
    gui.add(config, 'CURL', 0, 50).name('vorticity').step(1);
    gui.add(config, 'SPLAT_RADIUS', 0.01, 1.0).name('splat radius');
    gui.add(config, 'MAX_BRIGHTNESS', 0.2, 1.0).step(0.01).name('max brightness');
    gui.add(config, 'SHADING').name('shading').onFinishChange(updateKeywords);
    gui.add(config, 'COLORFUL').name('colorful');
    gui.add(config, 'PAUSED').name('paused').listen();

    gui.add({ fun: triggerRandomSplats }, 'fun').name('Random splats');

    let continuousRandomSplats = gui.add(config, 'CONTINUOUS_RANDOM_SPLATS').name('Continuous random splats').onChange(resetContinuousRandomSplats);
    continuousRandomSplats.__li.classList.add('wideLabel');

    let bloomFolder = gui.addFolder('Bloom');
    bloomFolder.add(config, 'BLOOM').name('enabled').onFinishChange(updateKeywords);
    bloomFolder.add(config, 'BLOOM_INTENSITY', 0.1, 2.0).name('intensity');
    bloomFolder.add(config, 'BLOOM_THRESHOLD', 0.0, 1.0).name('threshold');

    let sunraysFolder = gui.addFolder('Sunrays');
    sunraysFolder.add(config, 'SUNRAYS').name('enabled').onFinishChange(updateKeywords);
    sunraysFolder.add(config, 'SUNRAYS_WEIGHT', 0.3, 1.0).name('weight');

    let captureFolder = gui.addFolder('Capture');
    captureFolder.addColor(config, 'BACK_COLOR').name('background color');
    captureFolder.add(config, 'TRANSPARENT').name('transparent');
    captureFolder.add({ fun: captureScreenshot }, 'fun').name('take screenshot');

    if (isMobile())
        gui.close();
}

function isMobile (): boolean {
    return /Mobi|Android/i.test(navigator.userAgent);
}

function captureScreenshot () {
    let res = getResolution(config.CAPTURE_RESOLUTION);
    let target = createFBO(res.width, res.height, ext.formatRGBA.internalFormat, ext.formatRGBA.format, ext.halfFloatTexType, gl.NEAREST);
    render(target);

    let rawTexture = framebufferToTexture(target);
    let normalizedTexture = normalizeTexture(rawTexture, target.width, target.height);

    let captureCanvas = textureToCanvas(normalizedTexture, target.width, target.height);
    let datauri = captureCanvas.toDataURL();
    downloadURI('fluid.png', datauri);
    URL.revokeObjectURL(datauri);
}

function framebufferToTexture (target: FBO): Float32Array {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    let length = target.width * target.height * 4;
    let texture = new Float32Array(length);
    gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.FLOAT, texture);
    return texture;
}

function normalizeTexture (texture: Float32Array, width: number, height: number): Uint8Array {
    let result = new Uint8Array(texture.length);
    let id = 0;
    for (let i = height - 1; i >= 0; i--) {
        for (let j = 0; j < width; j++) {
            let nid = i * width * 4 + j * 4;
            result[nid + 0] = clamp01(texture[id + 0]) * 255;
            result[nid + 1] = clamp01(texture[id + 1]) * 255;
            result[nid + 2] = clamp01(texture[id + 2]) * 255;
            result[nid + 3] = clamp01(texture[id + 3]) * 255;
            id += 4;
        }
    }
    return result;
}

function clamp (input: number, min: number, max: number): number {
    return Math.min(Math.max(input, min), max);
}

function clamp01 (input: number): number {
    return clamp(input, 0, 1);
}

function textureToCanvas (texture: Uint8Array, width: number, height: number): HTMLCanvasElement {
    let captureCanvas = document.createElement('canvas');
    let ctx = captureCanvas.getContext('2d');
    if (ctx == null)
        throw new Error('Failed to acquire 2D canvas context');
    captureCanvas.width = width;
    captureCanvas.height = height;

    let imageData = ctx.createImageData(width, height);
    imageData.data.set(texture);
    ctx.putImageData(imageData, 0, 0);

    return captureCanvas;
}

function downloadURI (filename: string, uri: string) {
    let link = document.createElement('a');
    link.download = filename;
    link.href = uri;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

class Material {
    vertexShader: WebGLShader;
    fragmentShaderSource: string;
    programs: Record<number, WebGLProgram>;
    activeProgram: WebGLProgram | null;
    uniforms: UniformMap;

    constructor (vertexShader: WebGLShader, fragmentShaderSource: string) {
        this.vertexShader = vertexShader;
        this.fragmentShaderSource = fragmentShaderSource;
        this.programs = {};
        this.activeProgram = null;
        this.uniforms = {};
    }

    setKeywords (keywords: string[]) {
        let hash = 0;
        for (let i = 0; i < keywords.length; i++)
            hash += hashCode(keywords[i]);

        let program = this.programs[hash];
        if (program == null)
        {
            let fragmentShader = compileShader(gl.FRAGMENT_SHADER, this.fragmentShaderSource, keywords);
            program = createProgram(this.vertexShader, fragmentShader);
            this.programs[hash] = program;
        }

        if (program == this.activeProgram) return;

        this.uniforms = getUniforms(program);
        this.activeProgram = program;
    }

    bind () {
        gl.useProgram(this.activeProgram);
    }
}

class Program {
    uniforms: UniformMap;
    program: WebGLProgram;

    constructor (vertexShader: WebGLShader, fragmentShader: WebGLShader) {
        this.program = createProgram(vertexShader, fragmentShader);
        this.uniforms = getUniforms(this.program);
    }

    bind () {
        gl.useProgram(this.program);
    }
}

function createProgram (vertexShader: WebGLShader, fragmentShader: WebGLShader): WebGLProgram {
    let program = gl.createProgram();
    if (program == null)
        throw new Error('Failed to create WebGL program');
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        console.trace(gl.getProgramInfoLog(program));

    return program;
}

function getUniforms (program: WebGLProgram): UniformMap {
    let uniforms: UniformMap = {};
    let uniformCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < uniformCount; i++) {
        let info = gl.getActiveUniform(program, i);
        if (info == null) continue;
        uniforms[info.name] = gl.getUniformLocation(program, info.name);
    }
    return uniforms;
}

function compileShader (type: number, source: string, keywords?: string[] | null): WebGLShader {
    source = addKeywords(source, keywords);

    const shader = gl.createShader(type);
    if (shader == null)
        throw new Error('Failed to create WebGL shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        console.trace(gl.getShaderInfoLog(shader));

    return shader;
}

function addKeywords (source: string, keywords?: string[] | null): string {
    if (keywords == null) return source;
    let keywordsString = '';
    keywords.forEach(keyword => {
        keywordsString += '#define ' + keyword + '\n';
    });
    return keywordsString + source;
}

const baseVertexShader = compileShader(gl.VERTEX_SHADER, `
    precision highp float;

    attribute vec2 aPosition;
    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform vec2 texelSize;

    void main () {
        vUv = aPosition * 0.5 + 0.5;
        vL = vUv - vec2(texelSize.x, 0.0);
        vR = vUv + vec2(texelSize.x, 0.0);
        vT = vUv + vec2(0.0, texelSize.y);
        vB = vUv - vec2(0.0, texelSize.y);
        gl_Position = vec4(aPosition, 0.0, 1.0);
    }
`);

const blurVertexShader = compileShader(gl.VERTEX_SHADER, `
    precision highp float;

    attribute vec2 aPosition;
    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    uniform vec2 texelSize;

    void main () {
        vUv = aPosition * 0.5 + 0.5;
        float offset = 1.33333333;
        vL = vUv - texelSize * offset;
        vR = vUv + texelSize * offset;
        gl_Position = vec4(aPosition, 0.0, 1.0);
    }
`);

const blurShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    uniform sampler2D uTexture;

    void main () {
        vec4 sum = texture2D(uTexture, vUv) * 0.29411764;
        sum += texture2D(uTexture, vL) * 0.35294117;
        sum += texture2D(uTexture, vR) * 0.35294117;
        gl_FragColor = sum;
    }
`);

const copyShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    uniform sampler2D uTexture;

    void main () {
        gl_FragColor = texture2D(uTexture, vUv);
    }
`);

const clearShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    uniform sampler2D uTexture;
    uniform float value;

    void main () {
        gl_FragColor = value * texture2D(uTexture, vUv);
    }
`);

const colorShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;

    uniform vec4 color;

    void main () {
        gl_FragColor = color;
    }
`);

const checkerboardShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    uniform sampler2D uTexture;
    uniform float aspectRatio;

    #define SCALE 25.0

    void main () {
        vec2 uv = floor(vUv * SCALE * vec2(aspectRatio, 1.0));
        float v = mod(uv.x + uv.y, 2.0);
        v = v * 0.1 + 0.8;
        gl_FragColor = vec4(vec3(v), 1.0);
    }
`);

const displayShaderSource = `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform sampler2D uTexture;
    uniform sampler2D uBloom;
    uniform sampler2D uSunrays;
    uniform sampler2D uDithering;
    uniform vec2 ditherScale;
    uniform vec2 texelSize;
    uniform float maxBrightness;

    vec3 linearToGamma (vec3 color) {
        color = max(color, vec3(0));
        return max(1.055 * pow(color, vec3(0.416666667)) - 0.055, vec3(0));
    }

    vec4 softCap (vec3 color) {
        color = clamp(color, vec3(0.0), vec3(1e4));
        float peak = max(color.r, max(color.g, color.b));
        float cap = clamp(maxBrightness, 0.01, 1.0);
        float knee = cap * 0.625;
        if (peak <= knee)
            return vec4(color, peak);
        float headroom = cap - knee;
        float over = peak - knee;
        float compressed = knee + headroom * (over / (over + headroom));
        return vec4(color * (compressed / peak), compressed);
    }

    void main () {
        vec3 c = texture2D(uTexture, vUv).rgb;

    #ifdef SHADING
        vec3 lc = texture2D(uTexture, vL).rgb;
        vec3 rc = texture2D(uTexture, vR).rgb;
        vec3 tc = texture2D(uTexture, vT).rgb;
        vec3 bc = texture2D(uTexture, vB).rgb;

        float dx = length(rc) - length(lc);
        float dy = length(tc) - length(bc);

        vec3 n = normalize(vec3(dx, dy, length(texelSize)));
        vec3 l = vec3(0.0, 0.0, 1.0);

        float diffuse = clamp(dot(n, l) + 0.7, 0.7, 1.0);
        c *= diffuse;
    #endif

    #ifdef BLOOM
        vec3 bloom = texture2D(uBloom, vUv).rgb;
    #endif

    #ifdef SUNRAYS
        float sunrays = texture2D(uSunrays, vUv).r;
        c *= sunrays;
    #ifdef BLOOM
        bloom *= sunrays;
    #endif
    #endif

    #ifdef BLOOM
        float noise = texture2D(uDithering, vUv * ditherScale).r;
        noise = noise * 2.0 - 1.0;
        bloom += noise / 255.0;
        bloom = linearToGamma(bloom);
        c += bloom;
    #endif

        gl_FragColor = softCap(c);
    }
`;

const bloomPrefilterShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying vec2 vUv;
    uniform sampler2D uTexture;
    uniform vec3 curve;
    uniform float threshold;

    void main () {
        vec3 c = texture2D(uTexture, vUv).rgb;
        float br = max(c.r, max(c.g, c.b));
        float rq = clamp(br - curve.x, 0.0, curve.y);
        rq = curve.z * rq * rq;
        float scale = max(rq, br - threshold) / max(br, 0.0001);
        float bloomBr = max(br * scale, 0.0);
        c *= scale / (1.0 + bloomBr * 0.5);
        gl_FragColor = vec4(c, 0.0);
    }
`);

const bloomBlurShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform sampler2D uTexture;

    void main () {
        vec4 sum = vec4(0.0);
        sum += texture2D(uTexture, vL);
        sum += texture2D(uTexture, vR);
        sum += texture2D(uTexture, vT);
        sum += texture2D(uTexture, vB);
        sum *= 0.25;
        gl_FragColor = sum;
    }
`);

const bloomFinalShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform sampler2D uTexture;
    uniform float intensity;

    void main () {
        vec4 sum = vec4(0.0);
        sum += texture2D(uTexture, vL);
        sum += texture2D(uTexture, vR);
        sum += texture2D(uTexture, vT);
        sum += texture2D(uTexture, vB);
        sum *= 0.25;
        gl_FragColor = sum * intensity;
    }
`);

const sunraysMaskShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    uniform sampler2D uTexture;

    void main () {
        vec4 c = texture2D(uTexture, vUv);
        float br = max(c.r, max(c.g, c.b));
        c.a = 1.0 - min(max(br * 20.0, 0.0), 0.8);
        gl_FragColor = c;
    }
`);

const sunraysShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    uniform sampler2D uTexture;
    uniform float weight;

    #define ITERATIONS 16

    void main () {
        float Density = 0.3;
        float Decay = 0.95;
        float Exposure = 0.7;

        vec2 coord = vUv;
        vec2 dir = vUv - 0.5;

        dir *= 1.0 / float(ITERATIONS) * Density;
        float illuminationDecay = 1.0;

        float color = texture2D(uTexture, vUv).a;

        for (int i = 0; i < ITERATIONS; i++)
        {
            coord -= dir;
            float col = texture2D(uTexture, coord).a;
            color += col * illuminationDecay * weight;
            illuminationDecay *= Decay;
        }

        gl_FragColor = vec4(color * Exposure, 0.0, 0.0, 1.0);
    }
`);

const splatShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    uniform sampler2D uTarget;
    uniform float aspectRatio;
    uniform vec3 color;
    uniform vec2 point;
    uniform float radius;

    void main () {
        vec2 p = vUv - point.xy;
        p.x *= aspectRatio;
        vec3 splat = exp(-dot(p, p) / radius) * color;
        vec3 base = texture2D(uTarget, vUv).xyz;
        gl_FragColor = vec4(base + splat, 1.0);
    }
`);

const advectionShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    uniform sampler2D uVelocity;
    uniform sampler2D uSource;
    uniform vec2 texelSize;
    uniform vec2 dyeTexelSize;
    uniform float dt;
    uniform float dissipation;

    vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {
        vec2 st = uv / tsize - 0.5;

        vec2 iuv = floor(st);
        vec2 fuv = fract(st);

        vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);
        vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);
        vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);
        vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);

        return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
    }

    void main () {
    #ifdef MANUAL_FILTERING
        vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;
        vec4 result = bilerp(uSource, coord, dyeTexelSize);
    #else
        vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
        vec4 result = texture2D(uSource, coord);
    #endif
        float decay = 1.0 + dissipation * dt;
        gl_FragColor = result / decay;
    }`,
    ext.supportLinearFiltering ? null : ['MANUAL_FILTERING']
);

const divergenceShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uVelocity;

    void main () {
        float L = texture2D(uVelocity, vL).x;
        float R = texture2D(uVelocity, vR).x;
        float T = texture2D(uVelocity, vT).y;
        float B = texture2D(uVelocity, vB).y;

        vec2 C = texture2D(uVelocity, vUv).xy;
        if (vL.x < 0.0) { L = -C.x; }
        if (vR.x > 1.0) { R = -C.x; }
        if (vT.y > 1.0) { T = -C.y; }
        if (vB.y < 0.0) { B = -C.y; }

        float div = 0.5 * (R - L + T - B);
        gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
    }
`);

const curlShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uVelocity;

    void main () {
        float L = texture2D(uVelocity, vL).y;
        float R = texture2D(uVelocity, vR).y;
        float T = texture2D(uVelocity, vT).x;
        float B = texture2D(uVelocity, vB).x;
        float vorticity = R - L - T + B;
        gl_FragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);
    }
`);

const vorticityShader = compileShader(gl.FRAGMENT_SHADER, `
    precision highp float;
    precision highp sampler2D;

    varying vec2 vUv;
    varying vec2 vL;
    varying vec2 vR;
    varying vec2 vT;
    varying vec2 vB;
    uniform sampler2D uVelocity;
    uniform sampler2D uCurl;
    uniform float curl;
    uniform float dt;

    void main () {
        float L = texture2D(uCurl, vL).x;
        float R = texture2D(uCurl, vR).x;
        float T = texture2D(uCurl, vT).x;
        float B = texture2D(uCurl, vB).x;
        float C = texture2D(uCurl, vUv).x;

        vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
        force /= length(force) + 0.0001;
        force *= curl * C;
        force.y *= -1.0;

        vec2 velocity = texture2D(uVelocity, vUv).xy;
        velocity += force * dt;
        velocity = min(max(velocity, -1000.0), 1000.0);
        gl_FragColor = vec4(velocity, 0.0, 1.0);
    }
`);

const pressureShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uPressure;
    uniform sampler2D uDivergence;

    void main () {
        float L = texture2D(uPressure, vL).x;
        float R = texture2D(uPressure, vR).x;
        float T = texture2D(uPressure, vT).x;
        float B = texture2D(uPressure, vB).x;
        float C = texture2D(uPressure, vUv).x;
        float divergence = texture2D(uDivergence, vUv).x;
        float pressure = (L + R + B + T - divergence) * 0.25;
        gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);
    }
`);

const gradientSubtractShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    precision mediump sampler2D;

    varying highp vec2 vUv;
    varying highp vec2 vL;
    varying highp vec2 vR;
    varying highp vec2 vT;
    varying highp vec2 vB;
    uniform sampler2D uPressure;
    uniform sampler2D uVelocity;

    void main () {
        float L = texture2D(uPressure, vL).x;
        float R = texture2D(uPressure, vR).x;
        float T = texture2D(uPressure, vT).x;
        float B = texture2D(uPressure, vB).x;
        vec2 velocity = texture2D(uVelocity, vUv).xy;
        velocity.xy -= vec2(R - L, T - B);
        gl_FragColor = vec4(velocity, 0.0, 1.0);
    }
`);

const blit = (() => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);

    return (target: FBO | null, clear = false) => {
        if (target == null)
        {
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        else
        {
            gl.viewport(0, 0, target.width, target.height);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        }
        if (clear)
        {
            gl.clearColor(0.0, 0.0, 0.0, 1.0);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        // CHECK_FRAMEBUFFER_STATUS();
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }
})();

function CHECK_FRAMEBUFFER_STATUS () {
    let status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status != gl.FRAMEBUFFER_COMPLETE)
        console.trace("Framebuffer error: " + status);
}

let ditheringTexture = createTextureAsync('LDR_LLL1_0.png');

const blurProgram            = new Program(blurVertexShader, blurShader);
const copyProgram            = new Program(baseVertexShader, copyShader);
const clearProgram           = new Program(baseVertexShader, clearShader);
const colorProgram           = new Program(baseVertexShader, colorShader);
const checkerboardProgram    = new Program(baseVertexShader, checkerboardShader);
const bloomPrefilterProgram  = new Program(baseVertexShader, bloomPrefilterShader);
const bloomBlurProgram       = new Program(baseVertexShader, bloomBlurShader);
const bloomFinalProgram      = new Program(baseVertexShader, bloomFinalShader);
const sunraysMaskProgram     = new Program(baseVertexShader, sunraysMaskShader);
const sunraysProgram         = new Program(baseVertexShader, sunraysShader);
const splatProgram           = new Program(baseVertexShader, splatShader);
const advectionProgram       = new Program(baseVertexShader, advectionShader);
const divergenceProgram      = new Program(baseVertexShader, divergenceShader);
const curlProgram            = new Program(baseVertexShader, curlShader);
const vorticityProgram       = new Program(baseVertexShader, vorticityShader);
const pressureProgram        = new Program(baseVertexShader, pressureShader);
const gradienSubtractProgram = new Program(baseVertexShader, gradientSubtractShader);

const displayMaterial = new Material(baseVertexShader, displayShaderSource);

function createFramebuffers (prev?: Framebuffers): Framebuffers {
    let simRes = getResolution(config.SIM_RESOLUTION);
    let dyeRes = getResolution(config.DYE_RESOLUTION);

    const texType = ext.halfFloatTexType;
    const rgba    = ext.formatRGBA;
    const rg      = ext.formatRG;
    const r       = ext.formatR;
    const filtering = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

    gl.disable(gl.BLEND);

    const dye = prev == null
        ? createDoubleFBO(dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering)
        : resizeDoubleFBO(prev.dye, dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering);

    const velocity = prev == null
        ? createDoubleFBO(simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering)
        : resizeDoubleFBO(prev.velocity, simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering);

    const divergence = createFBO      (simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
    const curl       = createFBO      (simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
    const pressure   = createDoubleFBO(simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);

    const { bloom, bloomFramebuffers } = createBloomFramebuffers();
    const { sunrays, sunraysTemp } = createSunraysFramebuffers();

    return {
        dye,
        velocity,
        divergence,
        curl,
        pressure,
        bloom,
        bloomFramebuffers,
        sunrays,
        sunraysTemp
    };
}

function initFramebuffers () {
    fbos = createFramebuffers(fbos);
}

function createBloomFramebuffers (): { bloom: FBO; bloomFramebuffers: FBO[] } {
    let res = getResolution(config.BLOOM_RESOLUTION);

    const texType = ext.halfFloatTexType;
    const rgba = ext.formatRGBA;
    const filtering = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

    const bloom = createFBO(res.width, res.height, rgba.internalFormat, rgba.format, texType, filtering);
    const bloomFramebuffers: FBO[] = [];

    for (let i = 0; i < config.BLOOM_ITERATIONS; i++)
    {
        let width = res.width >> (i + 1);
        let height = res.height >> (i + 1);

        if (width < 2 || height < 2) break;

        let fbo = createFBO(width, height, rgba.internalFormat, rgba.format, texType, filtering);
        bloomFramebuffers.push(fbo);
    }

    return { bloom, bloomFramebuffers };
}

function createSunraysFramebuffers (): { sunrays: FBO; sunraysTemp: FBO } {
    let res = getResolution(config.SUNRAYS_RESOLUTION);

    const texType = ext.halfFloatTexType;
    const r = ext.formatR;
    const filtering = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

    return {
        sunrays:     createFBO(res.width, res.height, r.internalFormat, r.format, texType, filtering),
        sunraysTemp: createFBO(res.width, res.height, r.internalFormat, r.format, texType, filtering)
    };
}

function createFBO (w: number, h: number, internalFormat: number, format: number, type: number, param: number): FBO {
    gl.activeTexture(gl.TEXTURE0);
    let texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, param);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, param);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);

    let fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let texelSizeX = 1.0 / w;
    let texelSizeY = 1.0 / h;

    return {
        texture,
        fbo,
        width: w,
        height: h,
        texelSizeX,
        texelSizeY,
        attach (id: number) {
            gl.activeTexture(gl.TEXTURE0 + id);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            return id;
        }
    };
}

function createDoubleFBO (w: number, h: number, internalFormat: number, format: number, type: number, param: number): DoubleFBO {
    let fbo1 = createFBO(w, h, internalFormat, format, type, param);
    let fbo2 = createFBO(w, h, internalFormat, format, type, param);

    return {
        width: w,
        height: h,
        texelSizeX: fbo1.texelSizeX,
        texelSizeY: fbo1.texelSizeY,
        get read () {
            return fbo1;
        },
        set read (value: FBO) {
            fbo1 = value;
        },
        get write () {
            return fbo2;
        },
        set write (value: FBO) {
            fbo2 = value;
        },
        swap () {
            let temp = fbo1;
            fbo1 = fbo2;
            fbo2 = temp;
        }
    }
}

function resizeFBO (target: FBO, w: number, h: number, internalFormat: number, format: number, type: number, param: number): FBO {
    let newFBO = createFBO(w, h, internalFormat, format, type, param);
    copyProgram.bind();
    gl.uniform1i(copyProgram.uniforms.uTexture, target.attach(0));
    blit(newFBO);
    return newFBO;
}

function resizeDoubleFBO (target: DoubleFBO, w: number, h: number, internalFormat: number, format: number, type: number, param: number): DoubleFBO {
    if (target.width == w && target.height == h)
        return target;
    target.read = resizeFBO(target.read, w, h, internalFormat, format, type, param);
    target.write = createFBO(w, h, internalFormat, format, type, param);
    target.width = w;
    target.height = h;
    target.texelSizeX = 1.0 / w;
    target.texelSizeY = 1.0 / h;
    return target;
}

function createTextureAsync (url: string): DitheringTexture {
    let texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255]));

    let obj: DitheringTexture = {
        texture,
        width: 1,
        height: 1,
        attach (id: number) {
            gl.activeTexture(gl.TEXTURE0 + id);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            return id;
        }
    };

    let image = new Image();
    image.onload = () => {
        obj.width = image.width;
        obj.height = image.height;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
    };
    image.src = url;

    return obj;
}

function updateKeywords () {
    let displayKeywords: string[] = [];
    if (config.SHADING) displayKeywords.push("SHADING");
    if (config.BLOOM) displayKeywords.push("BLOOM");
    if (config.SUNRAYS) displayKeywords.push("SUNRAYS");
    displayMaterial.setKeywords(displayKeywords);
}

updateKeywords();
let fbos = createFramebuffers();
startGUI();
multipleSplats(Math.floor(Math.random() * 20) + 5);

function createSimpleArc (name: string, durationRange: [number, number], step: () => number): ArcDef {
    return {
        name,
        durationRange,
        create (): ActiveArc {
            return {
                isBusy: () => false,
                step
            };
        }
    };
}

function createDragBurstArc (opts: DragBurstArcOptions): ArcDef {
    return {
        name: opts.name,
        durationRange: opts.durationRange,
        create (): ActiveArc {
            let pendingDrags = 0;
            let burstIndex = 0;
            let hues: number[] = [];

            return {
                isBusy: () => pendingDrags > 0,
                step () {
                    if (pendingDrags === 0) {
                        pendingDrags = randInt(opts.countRange[0], opts.countRange[1]);
                        burstIndex = 0;
                        hues = opts.makePalette(pendingDrags);
                    }

                    const hue = hues[burstIndex++];
                    activeStrokes.push(makeRandomDragStroke(hue, opts.strokeDuration, opts.distRange, opts.forceScale, opts.gain));
                    pendingDrags--;

                    return pendingDrags > 0
                        ? randRange(opts.staggerRange[0], opts.staggerRange[1])
                        : randRange(opts.restRange[0], opts.restRange[1]);
                }
            };
        }
    };
}

const CONTINUOUS_ARCS: ArcDef[] = [
    createSimpleArc('spiral', [14, 24], () => {
        const { sx, sy } = getAspectScales();
        const rMin = randRange(0.03, 0.06);
        const rMax = randRange(0.22, 0.34);
        const driftX = randRange(-0.06, 0.06);
        const driftY = randRange(-0.06, 0.06);
        const marginX = Math.min((rMax + 0.015) * sx + Math.abs(driftX) + 0.04, 0.48);
        const marginY = Math.min((rMax + 0.015) * sy + Math.abs(driftY) + 0.04, 0.48);
        const cx = randRange(marginX, 1 - marginX);
        const cy = randRange(marginY, 1 - marginY);
        const arms = Math.random() < 0.45 ? 2 : 1;
        const dir = Math.random() < 0.5 ? 1 : -1;
        const turns = randRange(1.8, 3.2);
        const inward = Math.random() < 0.4;
        const r0 = inward ? rMax : rMin;
        const r1 = inward ? rMin : rMax;
        const startAngle = Math.random() * Math.PI * 2;
        const duration = randRange(2.6, 4.5);
        const baseHue = Math.random();
        const hueSpeed = randRange(0.06, 0.14);

        for (let i = 0; i < arms; i++) {
            const armOffset = (i * Math.PI * 2) / arms;
            const armHue = wrapHue(baseHue + i * 0.5);
            activeStrokes.push(createStroke({
                duration,
                hue: armHue,
                hueSpeed,
                forceScale: 0.9,
                gain: 1.05,
                sample (u, out) {
                    const angle = startAngle + armOffset + dir * turns * Math.PI * 2 * u;
                    const r = r0 + (r1 - r0) * u + 0.015 * Math.sin(u * Math.PI * 6);
                    out.x = cx + driftX * u + Math.cos(angle) * r * sx;
                    out.y = cy + driftY * u + Math.sin(angle) * r * sy;
                }
            }));
        }

        return duration + randRange(0.9, 2.0);
    }),
    createDragBurstArc({
        name: 'flurry',
        durationRange: [16, 26],
        countRange: [6, 10],
        strokeDuration: [0.35, 0.70],
        distRange: [0.24, 0.48],
        forceScale: 1.05,
        gain: 1.1,
        staggerRange: [0.09, 0.22],
        restRange: [3.5, 6.0],
        makePalette (count) {
            const baseHue = Math.random();
            const rainbow = Math.random() < 0.35;
            const hues = [];
            for (let i = 0; i < count; i++)
                hues.push(rainbow ? Math.random() : wrapHue(baseHue + randRange(-0.14, 0.14)));
            return hues;
        }
    }),
    createDragBurstArc({
        name: 'duet',
        durationRange: [18, 28],
        countRange: [2, 2],
        strokeDuration: [0.75, 1.25],
        distRange: [0.32, 0.58],
        forceScale: 0.95,
        gain: 1.15,
        staggerRange: [0.20, 0.55],
        restRange: [4.0, 5.5],
        makePalette () {
            const h = Math.random();
            return [h, wrapHue(h + randRange(0.35, 0.65))];
        }
    }),
    createSimpleArc('collider', [14, 22], () => {
        const { sx, sy } = getAspectScales();
        const radius = randRange(0.22, 0.34);
        const marginX = Math.min(radius * sx + 0.05, 0.48);
        const marginY = Math.min(radius * sy + 0.05, 0.48);
        const cx = randRange(marginX, 1 - marginX);
        const cy = randRange(marginY, 1 - marginY);
        const count = randInt(2, 4);
        const baseAngle = Math.random() * Math.PI * 2;
        const baseHue = Math.random();
        const duration = randRange(0.55, 0.90);
        const swirlSign = Math.random() < 0.5 ? 1 : -1;

        for (let i = 0; i < count; i++) {
            const angle = baseAngle + (i * Math.PI * 2) / count;
            const x0 = cx + Math.cos(angle) * radius * sx;
            const y0 = cy + Math.sin(angle) * radius * sy;
            const overshoot = randRange(0.02, 0.07);
            const x1 = cx - Math.cos(angle) * overshoot * sx;
            const y1 = cy - Math.sin(angle) * overshoot * sy;
            const bend = swirlSign * radius * randRange(0.10, 0.25);
            const ctrlX = (x0 + x1) * 0.5 - Math.sin(angle) * bend * sx;
            const ctrlY = (y0 + y1) * 0.5 + Math.cos(angle) * bend * sy;
            const hue = wrapHue(baseHue + i / count);

            activeStrokes.push(createCurvedDragStroke(x0, y0, ctrlX, ctrlY, x1, y1, {
                duration,
                hue,
                hueSpeed: 0.04,
                forceScale: 1.15,
                gain: 1.15
            }));
        }

        return duration + randRange(2.4, 4.2);
    }),
    createSimpleArc('ribbon', [14, 22], () => {
        const ratios = [[1, 2], [2, 3], [3, 2], [3, 4], [1, 3], [2, 1]];
        const [fx, fy] = ratios[randInt(0, ratios.length - 1)];
        const phaseX = Math.random() * Math.PI * 2;
        const phaseY = Math.random() * Math.PI * 2;
        const ampX = randRange(0.30, 0.42);
        const ampY = randRange(0.28, 0.40);
        const cycles = randRange(0.75, 1.25);
        const duration = randRange(5.0, 8.2);

        activeStrokes.push(createStroke({
            duration,
            hue: Math.random(),
            hueSpeed: randRange(0.08, 0.18),
            forceScale: 0.85,
            gain: 1.0,
            sample (u, out) {
                const theta = u * Math.PI * 2 * cycles;
                out.x = 0.5 + Math.sin(theta * fx + phaseX) * ampX;
                out.y = 0.5 + Math.sin(theta * fy + phaseY) * ampY;
            }
        }));

        return duration + randRange(0.8, 1.6);
    }),
    createSimpleArc('fireworks', [12, 20], () => {
        if (Math.random() < 0.7) {
            const bursts = Math.random() < 0.35 ? 2 : 1;
            const { sx, sy } = getAspectScales();
            const marginX = clamp(0.08 * sx + 0.08, 0.12, 0.42);
            const marginY = clamp(0.08 * sy + 0.08, 0.12, 0.42);
            for (let b = 0; b < bursts; b++) {
                spawnRadialStarburst(
                    randRange(marginX, 1 - marginX),
                    randRange(marginY, 1 - marginY),
                    randInt(5, 8),
                    Math.random(),
                    Math.random() < 0.35
                );
            }
        } else {
            splatStack.push(randInt(5, 10));
        }

        return randRange(1.5, 3.2);
    })
];

const strokePosScratch = { x: 0, y: 0 };
const strokeColorScratch = { r: 0, g: 0, b: 0 };

let lastUpdateTime = performance.now();
let colorUpdateTimer = 0.0;
update();

function update () {
    const dt = calcDeltaTime();
    if (resizeCanvas())
        initFramebuffers();
    updateColors(dt);
    updateContinuousRandomSplats(dt);
    applyInputs();
    if (!config.PAUSED)
        step(dt);
    render(null);
    requestAnimationFrame(update);
}

function calcDeltaTime (): number {
    let now = performance.now();
    let dt = (now - lastUpdateTime) / 1000;
    dt = clamp(dt, 0, 0.016666);
    lastUpdateTime = now;
    return dt;
}

function randRange (min: number, max: number): number {
    return min + Math.random() * (max - min);
}

function randInt (min: number, max: number): number {
    return min + Math.floor(Math.random() * (max - min + 1));
}

function wrapHue (hue: number): number {
    return ((hue % 1) + 1) % 1;
}

function getAspectScales (): { sx: number; sy: number } {
    const aspect = canvas.width > 0 && canvas.height > 0 ? canvas.width / canvas.height : 1;
    return aspect > 1 ? { sx: 1 / aspect, sy: 1 } : { sx: 1, sy: aspect };
}

function makeHueColor (hue: number, gain: number, out?: RGBColor): RGBColor {
    const c = HSVtoRGB(wrapHue(hue), 1.0, 1.0, out);
    const scale = 0.15 * gain;
    c.r *= scale;
    c.g *= scale;
    c.b *= scale;
    return c;
}

function createStroke (opts: StrokeOptions): Stroke {
    opts.sample(0, strokePosScratch);
    return {
        elapsed: 0,
        duration: Math.max(opts.duration, 0.05),
        prevX: clamp(strokePosScratch.x, 0.02, 0.98),
        prevY: clamp(strokePosScratch.y, 0.02, 0.98),
        hue: opts.hue,
        hueSpeed: opts.hueSpeed,
        forceScale: opts.forceScale,
        gain: opts.gain,
        sample: opts.sample
    };
}

function createCurvedDragStroke (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, opts: Omit<StrokeOptions, 'sample'>): Stroke {
    return createStroke({
        duration: opts.duration,
        hue: opts.hue,
        hueSpeed: opts.hueSpeed,
        forceScale: opts.forceScale,
        gain: opts.gain,
        sample (u, out) {
            const inv = 1.0 - u;
            out.x = inv * inv * x0 + 2.0 * inv * u * cx + u * u * x1;
            out.y = inv * inv * y0 + 2.0 * inv * u * cy + u * u * y1;
        }
    });
}

function makeRandomDragStroke (hue: number, durationRange: [number, number], distRange: [number, number], forceScale: number, gain: number): Stroke {
    const x0 = randRange(0.12, 0.88);
    const y0 = randRange(0.12, 0.88);
    let angle = Math.random() * Math.PI * 2;
    const dist = randRange(distRange[0], distRange[1]);

    let x1 = x0 + Math.cos(angle) * dist;
    let y1 = y0 + Math.sin(angle) * dist;
    if (x1 < 0.06 || x1 > 0.94 || y1 < 0.06 || y1 > 0.94) {
        angle += Math.PI;
        x1 = clamp(x0 + Math.cos(angle) * dist, 0.08, 0.92);
        y1 = clamp(y0 + Math.sin(angle) * dist, 0.08, 0.92);
    }

    const bend = randRange(-0.22, 0.22);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const cx = clamp((x0 + x1) * 0.5 - dy * bend, 0.05, 0.95);
    const cy = clamp((y0 + y1) * 0.5 + dx * bend, 0.05, 0.95);

    return createCurvedDragStroke(x0, y0, cx, cy, x1, y1, {
        duration: randRange(durationRange[0], durationRange[1]),
        hue,
        hueSpeed: randRange(0.03, 0.10),
        forceScale,
        gain
    });
}

function spawnRadialStarburst (cx: number, cy: number, count: number, baseHue: number, rainbow: boolean) {
    const { sx, sy } = getAspectScales();
    const startAngle = Math.random() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
        const angle = startAngle + (i * Math.PI * 2) / count + randRange(-0.18, 0.18);
        const offset = randRange(0.045, 0.075);
        const x = clamp(cx + Math.cos(angle) * offset * sx, 0.04, 0.96);
        const y = clamp(cy + Math.sin(angle) * offset * sy, 0.04, 0.96);
        const speed = randRange(250, 600);
        const hue = rainbow ? Math.random() : wrapHue(baseHue + randRange(-0.12, 0.12));
        const color = makeHueColor(hue, randRange(5.5, 8.5), strokeColorScratch);
        splat(x, y, Math.cos(angle) * speed, Math.sin(angle) * speed, color);
    }
}

function triggerRandomSplats () {
    splatStack.push(Math.floor(Math.random() * 20) + 5);
}

function resetContinuousRandomSplats () {
    continuousArc = null;
    continuousArcHandoffTimer = 0.0;
    activeStrokes.length = 0;
}

function startNextContinuousArc () {
    let idx = randInt(0, CONTINUOUS_ARCS.length - 1);
    if (CONTINUOUS_ARCS.length > 1 && idx === lastContinuousArcIndex)
        idx = (idx + 1 + randInt(0, CONTINUOUS_ARCS.length - 2)) % CONTINUOUS_ARCS.length;
    lastContinuousArcIndex = idx;

    const def = CONTINUOUS_ARCS[idx];
    const arc = def.create();
    continuousArc = {
        arc,
        remaining: randRange(def.durationRange[0], def.durationRange[1]),
        cooldown: arc.step()
    };
}

function stepActiveStrokes (dt: number) {
    if (dt <= 0 || activeStrokes.length === 0)
        return;

    let writeIdx = 0;
    for (let i = 0; i < activeStrokes.length; i++) {
        const stroke = activeStrokes[i];
        stroke.elapsed += dt;
        const t = Math.min(stroke.elapsed / stroke.duration, 1.0);
        const u = t * t * (3.0 - 2.0 * t);
        stroke.sample(u, strokePosScratch);

        const x = clamp(strokePosScratch.x, 0.02, 0.98);
        const y = clamp(strokePosScratch.y, 0.02, 0.98);
        const dx = correctDeltaX(x - stroke.prevX) * config.SPLAT_FORCE * stroke.forceScale;
        const dy = correctDeltaY(y - stroke.prevY) * config.SPLAT_FORCE * stroke.forceScale;
        stroke.prevX = x;
        stroke.prevY = y;

        if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
            if (config.COLORFUL)
                stroke.hue = wrapHue(stroke.hue + stroke.hueSpeed * dt);
            const color = makeHueColor(stroke.hue, stroke.gain * (dt * 60), strokeColorScratch);
            splat(x, y, dx, dy, color);
        }

        if (stroke.elapsed < stroke.duration)
            activeStrokes[writeIdx++] = stroke;
    }
    activeStrokes.length = writeIdx;
}

function updateContinuousRandomSplats (dt: number) {
    if (!config.CONTINUOUS_RANDOM_SPLATS || config.PAUSED)
        return;

    stepActiveStrokes(dt);

    if (continuousArc == null) {
        continuousArcHandoffTimer -= dt;
        if (continuousArcHandoffTimer <= 0)
            startNextContinuousArc();
        return;
    }

    continuousArc.remaining -= dt;
    continuousArc.cooldown -= dt;

    const arc = continuousArc.arc;
    if (continuousArc.cooldown <= 0 && (arc.isBusy() || continuousArc.remaining > 0))
        continuousArc.cooldown = arc.step();

    if (continuousArc.remaining <= 0 && !arc.isBusy() && activeStrokes.length === 0) {
        continuousArc = null;
        continuousArcHandoffTimer = randRange(0.6, 1.6);
    }
}

function resizeCanvas (): boolean {
    let width = scaleByPixelRatio(canvas.clientWidth);
    let height = scaleByPixelRatio(canvas.clientHeight);
    if (canvas.width != width || canvas.height != height) {
        canvas.width = width;
        canvas.height = height;
        return true;
    }
    return false;
}

function updateColors (dt: number) {
    if (!config.COLORFUL) return;

    colorUpdateTimer += dt * config.COLOR_UPDATE_SPEED;
    if (colorUpdateTimer >= 1) {
        colorUpdateTimer = wrap(colorUpdateTimer, 0, 1);
        pointers.forEach(p => {
            p.color = generateColor();
        });
    }
}

function applyInputs () {
    const splatAmount = splatStack.pop();
    if (splatAmount !== undefined)
        multipleSplats(splatAmount);

    pointers.forEach(p => {
        if (p.moved) {
            p.moved = false;
            splatPointer(p);
        }
    });
}

function step (dt: number) {
    const { velocity, curl, divergence, pressure, dye } = fbos;
    gl.disable(gl.BLEND);

    curlProgram.bind();
    gl.uniform2f(curlProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(curlProgram.uniforms.uVelocity, velocity.read.attach(0));
    blit(curl);

    vorticityProgram.bind();
    gl.uniform2f(vorticityProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(vorticityProgram.uniforms.uVelocity, velocity.read.attach(0));
    gl.uniform1i(vorticityProgram.uniforms.uCurl, curl.attach(1));
    gl.uniform1f(vorticityProgram.uniforms.curl, config.CURL);
    gl.uniform1f(vorticityProgram.uniforms.dt, dt);
    blit(velocity.write);
    velocity.swap();

    divergenceProgram.bind();
    gl.uniform2f(divergenceProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(divergenceProgram.uniforms.uVelocity, velocity.read.attach(0));
    blit(divergence);

    clearProgram.bind();
    gl.uniform1i(clearProgram.uniforms.uTexture, pressure.read.attach(0));
    gl.uniform1f(clearProgram.uniforms.value, config.PRESSURE);
    blit(pressure.write);
    pressure.swap();

    pressureProgram.bind();
    gl.uniform2f(pressureProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(pressureProgram.uniforms.uDivergence, divergence.attach(0));
    for (let i = 0; i < config.PRESSURE_ITERATIONS; i++) {
        gl.uniform1i(pressureProgram.uniforms.uPressure, pressure.read.attach(1));
        blit(pressure.write);
        pressure.swap();
    }

    gradienSubtractProgram.bind();
    gl.uniform2f(gradienSubtractProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(gradienSubtractProgram.uniforms.uPressure, pressure.read.attach(0));
    gl.uniform1i(gradienSubtractProgram.uniforms.uVelocity, velocity.read.attach(1));
    blit(velocity.write);
    velocity.swap();

    advectionProgram.bind();
    gl.uniform2f(advectionProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    if (!ext.supportLinearFiltering)
        gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, velocity.texelSizeX, velocity.texelSizeY);
    let velocityId = velocity.read.attach(0);
    gl.uniform1i(advectionProgram.uniforms.uVelocity, velocityId);
    gl.uniform1i(advectionProgram.uniforms.uSource, velocityId);
    gl.uniform1f(advectionProgram.uniforms.dt, dt);
    gl.uniform1f(advectionProgram.uniforms.dissipation, config.VELOCITY_DISSIPATION);
    blit(velocity.write);
    velocity.swap();

    if (!ext.supportLinearFiltering)
        gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, dye.texelSizeX, dye.texelSizeY);
    gl.uniform1i(advectionProgram.uniforms.uVelocity, velocity.read.attach(0));
    gl.uniform1i(advectionProgram.uniforms.uSource, dye.read.attach(1));
    gl.uniform1f(advectionProgram.uniforms.dissipation, config.DENSITY_DISSIPATION);
    blit(dye.write);
    dye.swap();
}

function render (target: FBO | null) {
    if (config.BLOOM)
        applyBloom(fbos.dye.read, fbos.bloom);
    if (config.SUNRAYS) {
        applySunrays(fbos.dye.read, fbos.dye.write, fbos.sunrays);
        blur(fbos.sunrays, fbos.sunraysTemp, 1);
    }

    if (target == null || !config.TRANSPARENT) {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.BLEND);
    }
    else {
        gl.disable(gl.BLEND);
    }

    if (!config.TRANSPARENT)
        drawColor(target, normalizeColor(config.BACK_COLOR));
    if (target == null && config.TRANSPARENT)
        drawCheckerboard(target);
    drawDisplay(target);
}

function drawColor (target: FBO | null, color: RGBColor) {
    colorProgram.bind();
    gl.uniform4f(colorProgram.uniforms.color, color.r, color.g, color.b, 1);
    blit(target);
}

function drawCheckerboard (target: FBO | null) {
    checkerboardProgram.bind();
    gl.uniform1f(checkerboardProgram.uniforms.aspectRatio, canvas.width / canvas.height);
    blit(target);
}

function drawDisplay (target: FBO | null) {
    let width = target == null ? gl.drawingBufferWidth : target.width;
    let height = target == null ? gl.drawingBufferHeight : target.height;

    displayMaterial.bind();
    if (config.SHADING)
        gl.uniform2f(displayMaterial.uniforms.texelSize, 1.0 / width, 1.0 / height);
    gl.uniform1f(displayMaterial.uniforms.maxBrightness, config.MAX_BRIGHTNESS);
    gl.uniform1i(displayMaterial.uniforms.uTexture, fbos.dye.read.attach(0));
    if (config.BLOOM) {
        gl.uniform1i(displayMaterial.uniforms.uBloom, fbos.bloom.attach(1));
        gl.uniform1i(displayMaterial.uniforms.uDithering, ditheringTexture.attach(2));
        let scale = getTextureScale(ditheringTexture, width, height);
        gl.uniform2f(displayMaterial.uniforms.ditherScale, scale.x, scale.y);
    }
    if (config.SUNRAYS)
        gl.uniform1i(displayMaterial.uniforms.uSunrays, fbos.sunrays.attach(3));
    blit(target);
}

function applyBloom (source: FBO, destination: FBO) {
    const { bloomFramebuffers } = fbos;
    if (bloomFramebuffers.length < 2)
        return;

    let last = destination;

    gl.disable(gl.BLEND);
    bloomPrefilterProgram.bind();
    let knee = config.BLOOM_THRESHOLD * config.BLOOM_SOFT_KNEE + 0.0001;
    let curve0 = config.BLOOM_THRESHOLD - knee;
    let curve1 = knee * 2;
    let curve2 = 0.25 / knee;
    gl.uniform3f(bloomPrefilterProgram.uniforms.curve, curve0, curve1, curve2);
    gl.uniform1f(bloomPrefilterProgram.uniforms.threshold, config.BLOOM_THRESHOLD);
    gl.uniform1i(bloomPrefilterProgram.uniforms.uTexture, source.attach(0));
    blit(last);

    bloomBlurProgram.bind();
    for (let i = 0; i < bloomFramebuffers.length; i++) {
        let dest = bloomFramebuffers[i];
        gl.uniform2f(bloomBlurProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
        gl.uniform1i(bloomBlurProgram.uniforms.uTexture, last.attach(0));
        blit(dest);
        last = dest;
    }

    gl.blendFunc(gl.ONE, gl.ONE);
    gl.enable(gl.BLEND);

    for (let i = bloomFramebuffers.length - 2; i >= 0; i--) {
        let baseTex = bloomFramebuffers[i];
        gl.uniform2f(bloomBlurProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
        gl.uniform1i(bloomBlurProgram.uniforms.uTexture, last.attach(0));
        gl.viewport(0, 0, baseTex.width, baseTex.height);
        blit(baseTex);
        last = baseTex;
    }

    gl.disable(gl.BLEND);
    bloomFinalProgram.bind();
    gl.uniform2f(bloomFinalProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
    gl.uniform1i(bloomFinalProgram.uniforms.uTexture, last.attach(0));
    gl.uniform1f(bloomFinalProgram.uniforms.intensity, config.BLOOM_INTENSITY);
    blit(destination);
}

function applySunrays (source: FBO, mask: FBO, destination: FBO) {
    gl.disable(gl.BLEND);
    sunraysMaskProgram.bind();
    gl.uniform1i(sunraysMaskProgram.uniforms.uTexture, source.attach(0));
    blit(mask);

    sunraysProgram.bind();
    gl.uniform1f(sunraysProgram.uniforms.weight, config.SUNRAYS_WEIGHT);
    gl.uniform1i(sunraysProgram.uniforms.uTexture, mask.attach(0));
    blit(destination);
}

function blur (target: FBO, temp: FBO, iterations: number) {
    blurProgram.bind();
    for (let i = 0; i < iterations; i++) {
        gl.uniform2f(blurProgram.uniforms.texelSize, target.texelSizeX, 0.0);
        gl.uniform1i(blurProgram.uniforms.uTexture, target.attach(0));
        blit(temp);

        gl.uniform2f(blurProgram.uniforms.texelSize, 0.0, target.texelSizeY);
        gl.uniform1i(blurProgram.uniforms.uTexture, temp.attach(0));
        blit(target);
    }
}

function splatPointer (pointer: Pointer) {
    let dx = pointer.deltaX * config.SPLAT_FORCE;
    let dy = pointer.deltaY * config.SPLAT_FORCE;
    splat(pointer.texcoordX, pointer.texcoordY, dx, dy, pointer.color);
}

function multipleSplats (amount: number) {
    for (let i = 0; i < amount; i++) {
        const color = generateColor();
        color.r *= 10.0;
        color.g *= 10.0;
        color.b *= 10.0;
        const x = Math.random();
        const y = Math.random();
        const dx = 1000 * (Math.random() - 0.5);
        const dy = 1000 * (Math.random() - 0.5);
        splat(x, y, dx, dy, color);
    }
}

function splat (x: number, y: number, dx: number, dy: number, color: RGBColor) {
    const { velocity, dye } = fbos;
    gl.disable(gl.BLEND);
    splatProgram.bind();
    gl.uniform1i(splatProgram.uniforms.uTarget, velocity.read.attach(0));
    gl.uniform1f(splatProgram.uniforms.aspectRatio, canvas.width / canvas.height);
    gl.uniform2f(splatProgram.uniforms.point, x, y);
    gl.uniform3f(splatProgram.uniforms.color, dx, dy, 0.0);
    gl.uniform1f(splatProgram.uniforms.radius, correctRadius(config.SPLAT_RADIUS / 100.0));
    blit(velocity.write);
    velocity.swap();

    gl.uniform1i(splatProgram.uniforms.uTarget, dye.read.attach(0));
    gl.uniform3f(splatProgram.uniforms.color, color.r, color.g, color.b);
    blit(dye.write);
    dye.swap();
}

function correctRadius (radius: number): number {
    let aspectRatio = canvas.width / canvas.height;
    if (aspectRatio > 1)
        radius *= aspectRatio;
    return radius;
}

canvas.addEventListener('mousedown', e => {
    let posX = scaleByPixelRatio(e.offsetX);
    let posY = scaleByPixelRatio(e.offsetY);
    let pointer = pointers.find(p => p.id == -1) ?? new Pointer();
    updatePointerDownData(pointer, -1, posX, posY);
});

canvas.addEventListener('mousemove', e => {
    let pointer = pointers[0];
    if (!pointer.down) return;
    let posX = scaleByPixelRatio(e.offsetX);
    let posY = scaleByPixelRatio(e.offsetY);
    updatePointerMoveData(pointer, posX, posY);
});

window.addEventListener('mouseup', () => {
    updatePointerUpData(pointers[0]);
});

canvas.addEventListener('touchstart', e => {
    e.preventDefault();
    const touches = e.targetTouches;
    while (touches.length >= pointers.length)
        pointers.push(new Pointer());
    for (let i = 0; i < touches.length; i++) {
        let posX = scaleByPixelRatio(touches[i].pageX);
        let posY = scaleByPixelRatio(touches[i].pageY);
        updatePointerDownData(pointers[i + 1], touches[i].identifier, posX, posY);
    }
});

canvas.addEventListener('touchmove', e => {
    e.preventDefault();
    const touches = e.targetTouches;
    for (let i = 0; i < touches.length; i++) {
        let pointer = pointers[i + 1];
        if (!pointer.down) continue;
        let posX = scaleByPixelRatio(touches[i].pageX);
        let posY = scaleByPixelRatio(touches[i].pageY);
        updatePointerMoveData(pointer, posX, posY);
    }
}, false);

window.addEventListener('touchend', e => {
    const touches = e.changedTouches;
    for (let i = 0; i < touches.length; i++)
    {
        let pointer = pointers.find(p => p.id == touches[i].identifier);
        if (pointer == null) continue;
        updatePointerUpData(pointer);
    }
});

window.addEventListener('keydown', e => {
    if (e.code === 'KeyP')
        config.PAUSED = !config.PAUSED;
    if (e.key === ' ')
        triggerRandomSplats();
});

function updatePointerDownData (pointer: Pointer, id: number, posX: number, posY: number) {
    pointer.id = id;
    pointer.down = true;
    pointer.moved = false;
    pointer.texcoordX = posX / canvas.width;
    pointer.texcoordY = 1.0 - posY / canvas.height;
    pointer.prevTexcoordX = pointer.texcoordX;
    pointer.prevTexcoordY = pointer.texcoordY;
    pointer.deltaX = 0;
    pointer.deltaY = 0;
    pointer.color = generateColor();
}

function updatePointerMoveData (pointer: Pointer, posX: number, posY: number) {
    pointer.prevTexcoordX = pointer.texcoordX;
    pointer.prevTexcoordY = pointer.texcoordY;
    pointer.texcoordX = posX / canvas.width;
    pointer.texcoordY = 1.0 - posY / canvas.height;
    pointer.deltaX = correctDeltaX(pointer.texcoordX - pointer.prevTexcoordX);
    pointer.deltaY = correctDeltaY(pointer.texcoordY - pointer.prevTexcoordY);
    pointer.moved = Math.abs(pointer.deltaX) > 0 || Math.abs(pointer.deltaY) > 0;
}

function updatePointerUpData (pointer: Pointer) {
    pointer.down = false;
}

function correctDeltaX (delta: number): number {
    let aspectRatio = canvas.width / canvas.height;
    if (aspectRatio < 1) delta *= aspectRatio;
    return delta;
}

function correctDeltaY (delta: number): number {
    let aspectRatio = canvas.width / canvas.height;
    if (aspectRatio > 1) delta /= aspectRatio;
    return delta;
}

function generateColor (): RGBColor {
    let c = HSVtoRGB(Math.random(), 1.0, 1.0);
    c.r *= 0.15;
    c.g *= 0.15;
    c.b *= 0.15;
    return c;
}

function HSVtoRGB (h: number, s: number, v: number, out?: RGBColor): RGBColor {
    let r = 0, g = 0, b = 0;
    let i = Math.floor(h * 6);
    let f = h * 6 - i;
    let p = v * (1 - s);
    let q = v * (1 - f * s);
    let t = v * (1 - (1 - f) * s);

    switch (i % 6) {
        case 0: r = v, g = t, b = p; break;
        case 1: r = q, g = v, b = p; break;
        case 2: r = p, g = v, b = t; break;
        case 3: r = p, g = q, b = v; break;
        case 4: r = t, g = p, b = v; break;
        case 5: r = v, g = p, b = q; break;
    }

    if (out != null) {
        out.r = r;
        out.g = g;
        out.b = b;
        return out;
    }

    return {
        r,
        g,
        b
    };
}

function normalizeColor (input: RGBColor): RGBColor {
    let output = {
        r: input.r / 255,
        g: input.g / 255,
        b: input.b / 255
    };
    return output;
}

function wrap (value: number, min: number, max: number): number {
    let range = max - min;
    if (range == 0) return min;
    return (value - min) % range + min;
}

function getResolution (resolution: number): { width: number; height: number } {
    let aspectRatio = gl.drawingBufferWidth / gl.drawingBufferHeight;
    if (aspectRatio < 1)
        aspectRatio = 1.0 / aspectRatio;

    let min = Math.round(resolution);
    let max = Math.round(resolution * aspectRatio);

    if (gl.drawingBufferWidth > gl.drawingBufferHeight)
        return { width: max, height: min };
    else
        return { width: min, height: max };
}

function getTextureScale (texture: DitheringTexture, width: number, height: number): { x: number; y: number } {
    return {
        x: width / texture.width,
        y: height / texture.height
    };
}

function scaleByPixelRatio (input: number): number {
    let pixelRatio = window.devicePixelRatio || 1;
    return Math.floor(input * pixelRatio);
}

function hashCode (s: string): number {
    if (s.length == 0) return 0;
    let hash = 0;
    for (let i = 0; i < s.length; i++) {
        hash = (hash << 5) - hash + s.charCodeAt(i);
        hash |= 0; // Convert to 32bit integer
    }
    return hash;
};