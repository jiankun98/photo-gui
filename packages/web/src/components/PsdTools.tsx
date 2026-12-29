import { useEffect, useRef, useState, type FormEvent } from 'react';
import { convertPsdIcc, editPsdChannels, listPsdChannels, preflightPsdFonts } from '@canvas-gui/formats-psd';
import wasmUrl from '../../../formats/psd/node_modules/lcms-wasm/dist/lcms.wasm?url';
import { makeTextPsd } from '../lib/psd-text';
import { downloadBytes } from '../lib/blob';
import './psd-tools.css';

const labels = { text: '新建文字', icc: 'ICC 校色', channel: '通道编辑', fonts: '字体检查' };
const status = { matched: '版本与字体轴匹配', ambiguous: '同名字体冲突，请核对版本及字重',
  missing: '未找到字体', 'axis-mismatch': '字体轴不匹配，请核对静态版与可变版',
  'unknown-version': '版本未知', 'version-mismatch': '版本不匹配' };
const names = { red: '红', green: '绿', blue: '蓝', alpha: '透明度', mask: '蒙版', filterMask: '智能滤镜蒙版',
  cyan: '青', magenta: '品红', yellow: '黄', black: '黑', spot: '专色' };
type Mode = keyof typeof labels;
const bytes = async (file: File) => new Uint8Array(await file.arrayBuffer());

export default function PsdTools({ original, dirty, close }: { original?: File; dirty: boolean; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>(original ? 'icc' : 'text');
  const [layout, setLayout] = useState('paragraph');
  const [planes, setPlanes] = useState<Awaited<ReturnType<typeof listPsdChannels>>>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    const current = dialog.current!;
    current.showModal();
    return () => current.close();
  }, []);
  useEffect(() => {
    if (mode !== 'channel' || !original) return;
    let active = true;
    bytes(original).then(listPsdChannels).then(items => {
      if (!active) return;
      setPlanes(items);
      if (!items.length) setFailure('没有可编辑的原生通道。请检查图层 ID 和图像模式。');
    }).catch(e => { if (active) setFailure(String(e)); });
    return () => { active = false; };
  }, [original, mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('');
    setFailure('');
    try {
      let result: Uint8Array;
      let note = '';
      if (mode === 'text') {
        result = await makeTextPsd(data);
      } else {
        if (!original) throw Error('请先打开 PSD 或 PSB 文件。');
        const input = await bytes(original);
        if (mode === 'fonts') {
          const fonts = await Promise.all((data.getAll('fonts') as File[]).map(bytes));
          const report = await preflightPsdFonts(input, fonts);
          setMessage(report.map(r => [r.name + ' · ' + status[r.status as keyof typeof status] + ' · ' + r.layers.join('、'),
            '文档版本 ' + (r.version || '未知'), ...r.inventory.map(f =>
              [f.name, f.version, f.coordinates?.join(', '), f.sha256.slice(0, 12)].filter(Boolean).join(' · '))
          ].join('\n')).join('\n\n') || '没有可检查的 Txt2 字体记录。');
          return;
        }
        if (mode === 'icc') {
          const policy = data.get('policy');
          const destination = await bytes(data.get('profile') as File);
          result = (await convertPsdIcc(input, { destination, wasmUrl,
            compensateBlends: policy === 'blend', flatten: policy === 'proof' })).bytes;
        } else {
          const plane = planes[Number(data.get('plane'))];
          const output = await editPsdChannels(input, { edits: [{ ...plane, edit({ data }) {
            const max = data instanceof Float32Array ? 1 : data instanceof Uint16Array ? 65535 : 255;
            for (let i = 0; i < data.length; i++) data[i] = max - data[i];
          } }] });
          result = output.bytes;
          note = output.warnings.join('\n');
        }
      }
      const base = mode === 'text' ? 'Typography' : original!.name.replace(/\.ps[bd]$/i, '') + '-' + mode;
      const file = base + (result[5] === 2 ? '.psb' : '.psd');
      downloadBytes(result, file, 'image/vnd.adobe.photoshop');
      setMessage(['已生成 ' + file, note].filter(Boolean).join('\n'));
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="psd-tools" ref={dialog} aria-label="PSD 工具" onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onDrop={e => { e.preventDefault(); e.stopPropagation(); }} onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}>
    <header><strong>PSD 工具</strong><button className="btn" disabled={busy} onClick={close}>关闭</button></header>
    <nav>{(Object.keys(labels) as Mode[]).map(key => <button type="button" key={key} disabled={busy}
      aria-pressed={mode === key} onClick={() => { setMode(key); setLayout('paragraph'); setMessage(''); setFailure(''); }}>{labels[key]}</button>)}</nav>
    {mode !== 'text' && !original ? <p>请先在编辑器打开 PSD 或 PSB 文件。</p> :
    <form key={mode} onSubmit={submit} onChange={() => { setMessage(''); setFailure(''); }}>
      <fieldset disabled={busy}>
        {mode !== 'text' && <small>使用原文件 {original?.name}。{dirty && '不含当前画布的未保存修改。'}所有操作仅在本机完成。</small>}
        {mode === 'text' && <>
          <label>文字内容<textarea name="text" required maxLength={8192} defaultValue="Typography" /></label>
          <label>本地字体<input required type="file" accept=".ttf,.otf" name="font" /></label>
          <div>
            <label>排版<select name="layout" value={layout} onChange={e => setLayout(e.target.value)}>
              <option value="paragraph">段落</option><option value="point">点文字</option><option value="vertical">竖排</option>
              <option value="arc">弧形</option><option value="curve">曲线路径</option>
            </select></label>
            <label>文字颜色<input type="color" name="color" defaultValue="#172a40" /></label>
            {layout === 'arc' && <label>弯曲百分比<input required type="number" name="bend" min="-100" max="100" defaultValue="22" /></label>}
          </div>
          <div>{([['size', '字号', 42], ['leading', '行距', 66], ['width', '画布宽', 960], ['height', '画布高', 540]] as const)
            .map(([name, label, value]) => <label key={name}>{label}<input required type="number" name={name} min="1" max="8000" defaultValue={value} /></label>)}</div>
          <small>新建白底可编辑 PSD，单位为像素，72 ppi。接收方需要相同字体。单行样式超出画布时请调整尺寸。</small>
        </>}
        {mode === 'icc' && <>
          <label>目标配置文件<input required type="file" accept=".icc,.icm" name="profile" /></label>
          <label>转换方式<select name="policy"><option value="layers">保留图层</option>
            <option value="blend">保留图层并补偿混合色差</option><option value="proof">合并为单层校样</option></select></label>
          <small>需要内嵌源 ICC。补偿适用于不透明底色上的 RGB8 正常、正片叠底和滤色图层，换底后需重新核对。</small>
        </>}
        {mode === 'channel' && <>
          <label>反转通道<select name="plane" required>{planes.map((p, i) =>
            <option key={i} value={i}>{p.path} · {names[p.channel]}{'layerId' in p && '  #' + p.layerId}</option>)}</select></label>
          <small>按原位深反转选中通道。32 位按 1 减去原值计算，超白值会变为负值。</small>
        </>}
        {mode === 'fonts' && <label>待核对字体<input type="file" multiple required name="fonts" accept=".otf,.ttf" /></label>}
        <button className="btn primary" disabled={busy || (mode === 'channel' && !planes.length)}>
          {busy ? '处理中…' : mode === 'fonts' ? '检查字体' : '生成并下载'}</button>
      </fieldset>
    </form>}
    {failure && <p role="alert">{failure}</p>}
    {message && <p role="status">{message}</p>}
  </dialog>;
}
