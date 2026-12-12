import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const DEFAULT_EDGE_VOICES = {
  baiyou: 'zh-CN-XiaochenNeural',
  wuxian: 'zh-CN-YunxiNeural',
  nezha: 'zh-CN-YunxiaNeural',
  xiaohei: 'zh-CN-YunxiaNeural',
  luye: 'zh-CN-XiaoyiNeural',
  zeyu: 'zh-CN-YunzeNeural',
  xuhuai: 'zh-CN-YunjianNeural',
  kali: 'zh-CN-YunyangNeural',
  laojun: 'zh-CN-YunjianNeural',
  dongdong: 'zh-CN-YunxiNeural',
};

export const DEFAULT_FISH_VOICES = {
  baiyou: 'e3eadb0f35df4c4b98cf0e4e1c6b302a',
  wuxian: '571eee5e0dee4185ad2bf729605c0002',
  luye: '3721fe0d93bd4a7a94a922ac9a426767',
  kali: 'd6a375a1dbe1477790a4e750a7bd4d21',
};

export const DEFAULT_TTS_CONFIG = {
  provider: 'edge', // 'siliconflow' | 'fish' | 'edge'
  siliconflowApiKey: '',
  siliconflowBaseUrl: 'https://api.siliconflow.cn/v1',
  siliconflowModel: 'FunAudioLLM/CosyVoice2-0.5B',
  fishApiKey: '',
  autoSpeak: false,
  userSiliconflowVoiceUri: '',
};

/**
 * Clean a Markdown agent reply into concise, natural spoken text:
 * - Removes <details>...</details> collapsed blocks (never reads code/dispatch dumps).
 * - Removes fenced code blocks, URLs, Windows/file paths, and Markdown formatting.
 * - Caps at maxChars cleanly at a sentence boundary so briefings stay 10-25s.
 */
export function extractSpeakableText(markdown, { maxChars = 280 } = {}) {
  let text = String(markdown || '');
  if (!text.trim()) return '';

  // 1. Remove <details>...</details> collapsible sections
  text = text.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, ' ');
  // Remove any stray HTML tags
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ');
  // 2. Remove fenced code blocks
  text = text.replace(/```[\s\S]*?```/g, ' ');
  // 3. Convert Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  // 4. Remove raw URLs and file:/// URIs
  text = text.replace(/(?:https?|file):\/\/[^\s)\]]+/gi, ' ');
  // 5. Remove Windows/Unix absolute file paths
  text = text.replace(/[A-Za-z]:\\[^\s`'"，。；！？、)\]]+/g, ' ');
  // 6. Clean inline code backticks (drop long paths/commands inside backticks, keep short tokens)
  text = text.replace(/`([^`]+)`/g, (_m, inner) => {
    const s = String(inner || '').trim();
    if (!s || s.length > 36 || /[\\/]/.test(s) || /^--/.test(s)) return ' ';
    return s;
  });
  // 7. Strip Markdown headings, quotes, list markers, bold/italic, tables
  text = text
    .replace(/^\s*\|?[-:| ]+\|?\s*$/gm, ' ')
    .replace(/\|/g, '，')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\[派单[^\]]*\]/g, '派单任务：')
    .replace(/\[提测[^\]]*\]/g, '提测报告：')
    .replace(/\[验收[^\]]*\]/g, '验收结论：');

  // 8. Collapse whitespace & newlines into natural pauses
  text = text
    .replace(/\r?\n+/g, '。')
    .replace(/\s+/g, ' ')
    .replace(/([。！？；，])\1+/g, '$1')
    .replace(/^[。，；：、\s]+/, '')
    .trim();

  if (text.length <= maxChars) return text;

  const sliced = text.slice(0, maxChars);
  const lastStop = Math.max(
    sliced.lastIndexOf('。'),
    sliced.lastIndexOf('！'),
    sliced.lastIndexOf('？'),
    sliced.lastIndexOf('；')
  );
  if (lastStop >= Math.floor(maxChars * 0.5)) {
    return sliced.slice(0, lastStop + 1);
  }
  return `${sliced}。`;
}

/**
 * Split cleaned speakable text into:
 * - Chunk 0: a short first sentence/clause (~18-45 chars) for ultra-low time-to-first-audio.
 * - Remaining chunks: medium segments (<= chunkMaxChars) synthesized concurrently while chunk 0 plays.
 */
export function splitSpeakableChunks(
  spokenText,
  { firstMaxChars = 42, chunkMaxChars = 110, minFirstChars = 12 } = {}
) {
  const clean = String(spokenText || '').trim();
  if (!clean) return [];
  if (clean.length <= firstMaxChars + 8) return [clean];

  // Split by strong Chinese/English sentence terminators while keeping punctuation attached
  const rawSentences = [];
  let buf = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    buf += ch;
    if ('。！？；!?'.includes(ch)) {
      const s = buf.trim();
      if (s) rawSentences.push(s);
      buf = '';
    }
  }
  if (buf.trim()) rawSentences.push(buf.trim());

  const chunks = [];
  let idx = 0;

  // Build Chunk 0 (first-sentence fast start)
  let first = '';
  while (idx < rawSentences.length) {
    const candidate = first ? `${first}${rawSentences[idx]}` : rawSentences[idx];
    if (!first) {
      first = candidate;
      idx++;
      if (first.length >= minFirstChars) break;
    } else if (candidate.length <= firstMaxChars) {
      first = candidate;
      idx++;
      if (first.length >= minFirstChars) break;
    } else {
      break;
    }
  }

  // If the first sentence itself is still long, split gently at a comma/pause near firstMaxChars
  if (first.length > firstMaxChars + 10) {
    const windowStr = first.slice(0, firstMaxChars + 4);
    const commaIdx = Math.max(
      windowStr.lastIndexOf('，'),
      windowStr.lastIndexOf(','),
      windowStr.lastIndexOf('、'),
      windowStr.lastIndexOf('：'),
      windowStr.lastIndexOf(':')
    );
    const splitAt = commaIdx >= minFirstChars ? commaIdx + 1 : firstMaxChars;
    const head = first.slice(0, splitAt).trim();
    const tail = first.slice(splitAt).trim();
    if (head) chunks.push(head);
    if (tail) rawSentences.splice(idx, 0, tail);
  } else if (first) {
    chunks.push(first);
  }

  // Group remaining sentences into balanced medium chunks
  let cur = '';
  while (idx < rawSentences.length) {
    const seg = rawSentences[idx++];
    if (!seg) continue;
    if (!cur) {
      if (seg.length <= chunkMaxChars) {
        cur = seg;
      } else {
        // Hard-wrap an extra-long sentence without punctuation
        let rest = seg;
        while (rest.length > chunkMaxChars) {
          const slice = rest.slice(0, chunkMaxChars);
          const comma = Math.max(slice.lastIndexOf('，'), slice.lastIndexOf(','));
          const cut = comma >= Math.floor(chunkMaxChars * 0.5) ? comma + 1 : chunkMaxChars;
          chunks.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut).trim();
        }
        cur = rest;
      }
      continue;
    }
    if (cur.length + seg.length <= chunkMaxChars) {
      cur += seg;
    } else {
      chunks.push(cur);
      cur = seg;
    }
  }
  if (cur) chunks.push(cur);

  // Merge a tiny trailing fragment back into the previous chunk to avoid awkward micro-clips
  if (chunks.length >= 2 && chunks[chunks.length - 1].length <= 8) {
    const last = chunks.pop();
    chunks[chunks.length - 1] += last;
  }

  return chunks.filter(Boolean);
}

export function maskSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}***`;
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

export function loadTtsConfig(configPath) {
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return { ...DEFAULT_TTS_CONFIG, ...parsed };
    }
  } catch {
    // ignore corrupt config
  }
  return { ...DEFAULT_TTS_CONFIG };
}

export function saveTtsConfig(configPath, nextConfig) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(nextConfig, null, 2), 'utf8');
}

function runExecFile(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message || '').trim();
        return reject(new Error(detail || `Command failed: ${bin}`));
      }
      resolve({ stdout, stderr });
    });
  });
}

/**
 * Upload a bot's local agents/<id>/voice.wav to SiliconFlow /uploads/audio/voice
 * and return the cloned voice URI (`speech:...`).
 */
export async function uploadVoiceToSiliconFlow({ apiKey, baseUrl, model, botId, wavPath, refText }) {
  if (!apiKey) throw new Error('尚未填写硅基流动 API Key');
  if (!fs.existsSync(wavPath)) throw new Error(`未找到角色参考音频：${wavPath}`);

  const base = String(baseUrl || DEFAULT_TTS_CONFIG.siliconflowBaseUrl).replace(/\/+$/, '');
  const audioB64 = fs.readFileSync(wavPath).toString('base64');
  const payload = {
    model: model || DEFAULT_TTS_CONFIG.siliconflowModel,
    customName: `zszm-${botId}-${Date.now().toString(36)}`,
    audio: `data:audio/wav;base64,${audioB64}`,
  };
  if (refText && String(refText).trim()) {
    payload.text = String(refText).trim();
  }

  const res = await fetch(`${base}/uploads/audio/voice`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.uri) {
    throw new Error(data?.message || data?.error?.message || `硅基流动上传音色失败 (HTTP ${res.status})`);
  }
  return data.uri;
}

async function fetchSiliconFlowAudio({ apiKey, baseUrl, model, voiceUri, text, signal }) {
  const base = String(baseUrl || DEFAULT_TTS_CONFIG.siliconflowBaseUrl).replace(/\/+$/, '');
  const res = await fetch(`${base}/audio/speech`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || DEFAULT_TTS_CONFIG.siliconflowModel,
      input: text,
      voice: voiceUri,
      response_format: 'mp3',
      speed: 1.05,
    }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`硅基流动语音合成失败 (HTTP ${res.status}): ${errText.slice(0, 180)}`);
  }
  return res;
}

async function fetchFishAudio({ apiKey, voiceId, text, signal }) {
  const res = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text,
      reference_id: voiceId,
      format: 'mp3',
      latency: 'balanced',
    }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Fish Audio 语音合成失败 (HTTP ${res.status}): ${errText.slice(0, 180)}`);
  }
  return res;
}

function writeBufferAtomically(outPath, buf) {
  const tmpPath = `${outPath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

async function synthesizeWithSiliconFlow({ apiKey, baseUrl, model, voiceUri, text, outPath, signal }) {
  const res = await fetchSiliconFlowAudio({ apiKey, baseUrl, model, voiceUri, text, signal });
  const buf = Buffer.from(await res.arrayBuffer());
  writeBufferAtomically(outPath, buf);
}

async function synthesizeWithFishAudio({ apiKey, voiceId, text, outPath, signal }) {
  const res = await fetchFishAudio({ apiKey, voiceId, text, signal });
  const buf = Buffer.from(await res.arrayBuffer());
  writeBufferAtomically(outPath, buf);
}

async function synthesizeWithEdgeTts({ voiceName, text, outPath }) {
  const tmpPath = `${outPath}.${process.pid}.${Date.now().toString(36)}.tmp.mp3`;
  try {
    await runExecFile('python', [
      '-m',
      'edge_tts',
      '--voice',
      voiceName,
      '--rate=+6%',
      '--text',
      text,
      '--write-media',
      tmpPath,
    ]);
    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function resolveTtsTarget({ bot, text, config, cacheDir, skipExtract = false }) {
  const spokenText = skipExtract ? String(text || '').trim().slice(0, 360) : extractSpeakableText(text);
  if (!spokenText) {
    throw new Error('这条消息没有可朗读的文字内容（全是代码或空文本）');
  }
  fs.mkdirSync(cacheDir, { recursive: true });

  let effectiveProvider = config.provider || 'edge';
  let voiceKey = DEFAULT_EDGE_VOICES[bot?.id] || 'zh-CN-YunxiNeural';

  if (effectiveProvider === 'siliconflow') {
    if (config.siliconflowApiKey && bot?.siliconflowVoiceUri) {
      voiceKey = bot.siliconflowVoiceUri;
    } else {
      effectiveProvider = 'edge';
    }
  } else if (effectiveProvider === 'fish') {
    const fid = bot?.fishVoiceId || DEFAULT_FISH_VOICES[bot?.id];
    if (config.fishApiKey && fid) {
      voiceKey = fid;
    } else {
      effectiveProvider = 'edge';
    }
  }

  const hash = crypto
    .createHash('sha1')
    .update(`${effectiveProvider}|${voiceKey}|${spokenText}`)
    .digest('hex')
    .slice(0, 20);
  const filename = `${bot?.id || 'bot'}_${effectiveProvider}_${hash}.mp3`;
  const outPath = path.join(cacheDir, filename);
  const cached = fs.existsSync(outPath) && fs.statSync(outPath).size > 256;

  return {
    spokenText,
    effectiveProvider,
    voiceKey,
    filename,
    outPath,
    url: `/tts-cache/${filename}`,
    cached,
  };
}

/**
 * Plan multi-chunk speech playback (first-sentence fast start + concurrent remaining chunks).
 */
export function planBotSpeech({ bot, text, config, cacheDir }) {
  const fullSpoken = extractSpeakableText(text);
  if (!fullSpoken) {
    throw new Error('这条消息没有可朗读的文字内容（全是代码或空文本）');
  }
  const chunkTexts = splitSpeakableChunks(fullSpoken);
  let resolvedProvider = config.provider || 'edge';
  const chunks = chunkTexts.map((chunkText, index) => {
    const target = resolveTtsTarget({
      bot,
      text: chunkText,
      config,
      cacheDir,
      skipExtract: true,
    });
    resolvedProvider = target.effectiveProvider;
    return {
      index,
      text: target.spokenText,
      cached: target.cached,
      url: target.cached ? target.url : null,
    };
  });

  return {
    spokenText: fullSpoken,
    provider: resolvedProvider,
    chunks,
  };
}

/**
 * Synthesize speech for a bot reply with automatic caching and fallback to edge-tts.
 */
export async function synthesizeBotSpeech({ bot, text, config, cacheDir, skipExtract = false, signal }) {
  const target = resolveTtsTarget({ bot, text, config, cacheDir, skipExtract });

  if (target.cached) {
    return {
      url: target.url,
      provider: target.effectiveProvider,
      spokenText: target.spokenText,
      cached: true,
    };
  }

  if (target.effectiveProvider === 'siliconflow') {
    await synthesizeWithSiliconFlow({
      apiKey: config.siliconflowApiKey,
      baseUrl: config.siliconflowBaseUrl,
      model: config.siliconflowModel,
      voiceUri: target.voiceKey,
      text: target.spokenText,
      outPath: target.outPath,
      signal,
    });
  } else if (target.effectiveProvider === 'fish') {
    await synthesizeWithFishAudio({
      apiKey: config.fishApiKey,
      voiceId: target.voiceKey,
      text: target.spokenText,
      outPath: target.outPath,
      signal,
    });
  } else {
    await synthesizeWithEdgeTts({
      voiceName: target.voiceKey,
      text: target.spokenText,
      outPath: target.outPath,
    });
  }

  return {
    url: target.url,
    provider: target.effectiveProvider,
    spokenText: target.spokenText,
    cached: false,
  };
}

/**
 * Stream MP3 audio directly to an Express response while tee-writing to local cache.
 * Eliminates full-buffer blocking wait for SiliconFlow / Fish Audio.
 */
export async function streamBotSpeechToResponse({
  bot,
  text,
  config,
  cacheDir,
  skipExtract = true,
  res,
  signal,
}) {
  const target = resolveTtsTarget({ bot, text, config, cacheDir, skipExtract });

  const setAudioHeaders = (cacheStatus) => {
    res.status(200);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-TTS-Provider', target.effectiveProvider);
    res.setHeader('X-TTS-Cache', cacheStatus);
  };

  if (target.cached) {
    setAudioHeaders('HIT');
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(target.outPath);
      rs.on('error', reject);
      res.on('close', () => {
        rs.destroy();
        resolve();
      });
      rs.on('end', resolve);
      rs.pipe(res);
    });
    return;
  }

  if (target.effectiveProvider === 'edge') {
    await synthesizeWithEdgeTts({
      voiceName: target.voiceKey,
      text: target.spokenText,
      outPath: target.outPath,
    });
    if (res.writableEnded || signal?.aborted) return;
    setAudioHeaders('MISS-FILE');
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(target.outPath);
      rs.on('error', reject);
      res.on('close', () => {
        rs.destroy();
        resolve();
      });
      rs.on('end', resolve);
      rs.pipe(res);
    });
    return;
  }

  const upstreamRes =
    target.effectiveProvider === 'siliconflow'
      ? await fetchSiliconFlowAudio({
          apiKey: config.siliconflowApiKey,
          baseUrl: config.siliconflowBaseUrl,
          model: config.siliconflowModel,
          voiceUri: target.voiceKey,
          text: target.spokenText,
          signal,
        })
      : await fetchFishAudio({
          apiKey: config.fishApiKey,
          voiceId: target.voiceKey,
          text: target.spokenText,
          signal,
        });

  if (!upstreamRes.body) {
    const buf = Buffer.from(await upstreamRes.arrayBuffer());
    if (buf.length > 256) writeBufferAtomically(target.outPath, buf);
    setAudioHeaders('MISS-BUF');
    res.end(buf);
    return;
  }

  setAudioHeaders('MISS-STREAM');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const tmpPath = `${target.outPath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const ws = fs.createWriteStream(tmpPath);
  let totalBytes = 0;
  let completed = false;
  const reader = upstreamRes.body.getReader();

  const cleanupTmp = () => {
    try {
      ws.destroy();
    } catch {}
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  };

  try {
    while (true) {
      if (signal?.aborted || res.destroyed || res.writableEnded) {
        try {
          await reader.cancel();
        } catch {}
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value || value.length === 0) continue;
      const chunk = Buffer.from(value);
      totalBytes += chunk.length;
      ws.write(chunk);
      if (!res.destroyed && !res.writableEnded) {
        res.write(chunk);
      }
    }

    if (completed && totalBytes > 256) {
      await new Promise((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        ws.end();
      });
      try {
        fs.renameSync(tmpPath, target.outPath);
      } catch {
        cleanupTmp();
      }
    } else {
      cleanupTmp();
    }

    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  } catch (err) {
    cleanupTmp();
    throw err;
  }
}

/**
 * Normalize an uploaded custom reference audio buffer into 24kHz mono WAV (<= 15s) via ffmpeg.
 */
export async function normalizeReferenceAudio({ inputPath, outputWavPath }) {
  await runExecFile('ffmpeg', [
    '-y',
    '-i',
    inputPath,
    '-t',
    '15',
    '-ar',
    '24000',
    '-ac',
    '1',
    outputWavPath,
  ]);
}
