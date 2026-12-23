// =====================================================================
// public/voice.js — Real Web Audio API "Voice as a Vital Sign" Engine
// =====================================================================
const VoiceVital = {
  stream: null, ctx: null, analyser: null, recorder: null, chunks: [], raf: null, t0: 0, active: false,

  async start(canvas, onTick) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone not available in this browser. Try Chrome or use the demo sample.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    src.connect(this.analyser);
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (e) => { if (e.data?.size) this.chunks.push(e.data); };
    this.recorder.start();
    this.t0 = performance.now();
    this.active = true;
    const buf = new Uint8Array(this.analyser.fftSize);
    const draw = () => {
      if (!this.active) return;
      this.analyser.getByteTimeDomainData(buf);
      if (canvas) {
        const g = canvas.getContext("2d");
        g.fillStyle = "#f6f3ed";
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.strokeStyle = "#13413a";
        g.lineWidth = 2;
        g.beginPath();
        const step = canvas.width / buf.length;
        for (let i = 0; i < buf.length; i++) {
          const y = (buf[i] / 128) * (canvas.height / 2);
          i === 0 ? g.moveTo(0, y) : g.lineTo(i * step, y);
        }
        g.stroke();
      }
      if (onTick) onTick(((performance.now() - this.t0) / 1000).toFixed(1));
      this.raf = requestAnimationFrame(draw);
    };
    draw();
  },

  async stop() {
    if (!this.active || !this.recorder) return null;
    this.active = false;
    cancelAnimationFrame(this.raf);
    const blob = await new Promise((res) => { this.recorder.onstop = () => res(new Blob(this.chunks, { type: "audio/webm" })); this.recorder.stop(); });
    const durationSec = Math.max(0.8, (performance.now() - this.t0) / 1000);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    const ab = await blob.arrayBuffer();
    const dctx = new (window.AudioContext || window.webkitAudioContext)();
    const audio = await dctx.decodeAudioData(ab);
    const ch = audio.getChannelData(0);
    const frame = Math.floor(audio.sampleRate * 0.03);
    let rmsSum = 0, zcrSum = 0, voiced = 0, peaks = 0, prev = false, frames = 0;
    for (let i = 0; i + frame < ch.length; i += frame) {
      let sq = 0, zc = 0;
      for (let j = 0; j < frame; j++) {
        const s = ch[i + j];
        sq += s * s;
        if (j > 0 && ((ch[i + j - 1] >= 0 && s < 0) || (ch[i + j - 1] < 0 && s >= 0))) zc++;
      }
      const r = Math.sqrt(sq / frame);
      rmsSum += r; zcrSum += zc / frame;
      const v = r > 0.015;
      if (v) voiced++;
      if (v && !prev) peaks++;
      prev = v; frames++;
    }
    await dctx.close().catch(() => {});
    if (this.ctx) await this.ctx.close().catch(() => {});
    return {
      duration_sec: Number(durationSec.toFixed(1)),
      rms_energy: Number((frames ? rmsSum / frames : 0.08).toFixed(4)),
      zero_crossing_rate: Number((frames ? zcrSum / frames : 0.09).toFixed(4)),
      voiced_ratio: Number((frames ? voiced / frames : 0.6).toFixed(3)),
      pause_ratio: Number(Math.max(0, 1 - (frames ? voiced / frames : 0.6)).toFixed(3)),
      speech_rate_proxy: Number(Math.max(0.4, peaks / durationSec).toFixed(2)),
      source: "microphone"
    };
  }
};
