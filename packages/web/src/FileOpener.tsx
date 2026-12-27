import { useRef, useState } from 'react';
import { DropZone, EmptyState } from './components/DropZone';
import { ErrorView } from './components/ErrorView';
import { Toolbar } from './components/Toolbar';
import { StatusBar } from './components/StatusBar';
import type { LoadResult } from './lib/package';

type Editor = typeof import('./App');
type OpenFile = { id: number; Editor: Editor['App']; load: Awaited<ReturnType<Editor['readFile']>> };
const idle = () => {};

export function FileOpener() {
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState('');
  const [opened, setOpened] = useState<OpenFile>();
  const [failure, setFailure] = useState<LoadResult>();

  async function openFile(file: File) {
    const id = ++request.current;
    setPending(file.name);
    try {
      const { App, readFile } = await import('./App');
      const load = await readFile(file);
      // A slower import must never replace a file selected more recently.
      if (id !== request.current) return;
      if (load.ok && load.contents) {
        setFailure(undefined);
        setOpened({ id, Editor: App, load });
      } else {
        setFailure(load);
      }
    } catch (error) {
      if (id !== request.current) return;
      setFailure({
        ok: false, fileName: file.name, bytes: file.size, warnings: [],
        errors: [{ code: 'WEB_OPEN_FAILED', stage: 'viewer.open', message: String(error) }]
      });
    } finally {
      if (id === request.current) setPending('');
    }
  }

  return (
    <div className="app"
      onDragOver={event => { event.preventDefault(); setDragging(true); }}
      onDragLeave={event => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        const file = event.dataTransfer.files?.[0];
        if (file) void openFile(file);
      }}
    >
      {pending && <div className="banner" role="status">正在打开 {pending}…</div>}
      {opened && failure && (
        <div className="banner error" role="alert">
          无法打开 {failure.fileName}。{failure.errors[0]?.message}
          <button type="button" className="btn" onClick={() => setFailure(undefined)}>关闭</button>
        </div>
      )}
      {opened ? <opened.Editor key={opened.id} load={opened.load} openFile={openFile} /> : (
        <>
          <Toolbar fileName={failure?.fileName ?? null} hasPackage={false} onOpenFile={openFile}
            viewMode="preview" zoom={1} zoomMode="fit" canUndo={false} canRedo={false}
            dirty={false} picking={false} exporting={false} rendering={false}
            onViewModeChange={idle} onZoomIn={idle} onZoomOut={idle} onZoomFit={idle} onZoomActual={idle}
            onExportPng={idle} onExportHtml={idle} onRenderPng={idle} onExportPackage={idle}
            onUndo={idle} onRedo={idle} onTogglePicking={idle} />
          <div className="workspace">
            <div className="center">
              {failure
                ? <ErrorView fileName={failure.fileName} errors={failure.errors} onReset={() => setFailure(undefined)} />
                : <EmptyState onPick={() => input.current?.click()} />}
            </div>
          </div>
          <StatusBar fileName={failure?.fileName ?? null} bytes={failure?.bytes ?? 0} manifest={null}
            nodeCount={0} zoom={1} warnings={failure?.warnings ?? []} errors={failure?.errors ?? []}
            viewMode="preview" dirty={false} historyLabel="" canUndo={false} canRedo={false} />
          <input type="file" ref={input} accept=".cgpkg,.psd,.psb,.sketch,.json" hidden
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void openFile(file);
              event.target.value = '';
            }} />
        </>
      )}
      <DropZone visible={dragging} />
    </div>
  );
}
