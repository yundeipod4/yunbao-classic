import { useCallback, useEffect, useRef, useState } from 'react';
import { SIDECAR_BASE, sidecarFetch } from './sidecarUrl';

/**
 * 语音输入（对标桌宠）。两条路径：
 * 1) 若 WebView 支持 WebSpeech（webkitSpeechRecognition）→ 本地实时识别 + 字幕。
 * 2) 否则（Tauri WKWebView 常见）→ 触发**内嵌云宝桌宠**的原生语音（SFSpeech + 全屏光晕），
 *    桌宠转写回传 workstation-inbox → 工作台轮询消费填输入框（App 层已实现）。
 * 仅当前包的桌宠可接收转写请求。请求回执和麦克风实际状态分别展示。
 */

async function triggerCompanionVoice(): Promise<boolean> {
  try {
    const res = await sidecarFetch(`${SIDECAR_BASE}/api/voice/trigger`, { method: 'POST' });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => ({}))) as { triggered?: boolean };
    return data.triggered === true;
  } catch {
    return false;
  }
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

function getSpeechCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    SpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function useVoiceInput(onFinal: (text: string) => void) {
  // 麦克风按钮始终可用：本地 WebSpeech 可用则用它，否则触发内嵌桌宠原生语音
  const [webSpeechOK] = useState(() => getSpeechCtor() !== null);
  const supported = true;
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const finalRef = useRef<(text: string) => void>(onFinal);
  finalRef.current = onFinal;
  const accRef = useRef('');

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;
    accRef.current = '';
    setTranscript('');
    rec.onresult = (event: unknown) => {
      const e = event as { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> };
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const res = e.results[i];
        const text = res[0]?.transcript ?? '';
        if (res.isFinal) accRef.current += text;
        else interim += text;
      }
      setTranscript(accRef.current + interim);
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      const finalText = accRef.current.trim();
      if (finalText) finalRef.current(finalText);
      setTranscript('');
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }, []);

  const toggle = useCallback(() => {
    if (webSpeechOK) {
      if (listening) stop();
      else start();
    } else {
      // WKWebView 无 WebSpeech → 触发内嵌桌宠原生语音（转写经 inbox 回填）；失败给可见提示
      setHint('正在唤起云宝桌宠语音…');
      void triggerCompanionVoice().then((ok) => {
        setHint(ok ? '已请求切换语音输入。看到聆听提示后说话，再点麦克风结束。' : '无法连接当前版本的桌宠，请确认桌宠正在运行。');
        setTimeout(() => setHint(null), ok ? 4000 : 5000);
      });
    }
  }, [webSpeechOK, listening, start, stop]);

  useEffect(() => () => recRef.current?.abort(), []);

  return { supported, webSpeechOK, listening, transcript, hint, start, stop, toggle };
}
