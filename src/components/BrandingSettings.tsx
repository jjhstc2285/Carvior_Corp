import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, Image as ImageIcon, Loader2, Trash2, Upload, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { fetchMe } from '../lib/auth';
import { useAuth } from '../authStore';

/**
 * 상사 간판 바꾸기 — 상호·로고·대문 사진.
 *
 * 이 제품은 카비어가 만들어 주지만, 상사 직원 눈에는 **자기 회사 전산**으로 보여야
 * 한다. 왼쪽 위에 남의 상호가 박혀 있으면 사장님이 거래처 앞에서 화면을 못 펼친다.
 *
 * 관리자만 들어온다(서버도 다시 막는다 — 화면에서 버튼을 숨기는 건 잠금이 아니다).
 * 바꾼 뒤에는 내 정보를 다시 받아 와서 왼쪽 위가 그 자리에서 바뀌게 한다 —
 * "저장했습니다"만 띄우고 화면이 그대로면 사람은 안 된 줄 안다.
 */
export default function BrandingSettings({ onClose }: { onClose: () => void }) {
  const { user, login } = useAuth();
  const [name, setName] = useState(user?.tenant?.name ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const logoRef = useRef<HTMLInputElement>(null);
  /*
    창을 열면 지금 값을 서버에서 다시 읽는다.

    로그인할 때 받아 둔 것만 믿으면, 이 기능이 생기기 전에 로그인해 둔 사람에게는
    상호 칸이 **빈 채로** 뜬다. 그러면 저장 단추가 잠겨 있어서 "저장이 안 된다"가 된다.
  */
  const [shopCode, setShopCode] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let dead = false;
    api<{ code: string; name: string; logoUrl: string | null; coverUrl: string | null }>('/tenant/branding')
      .then(t => {
        if (dead) return;
        setShopCode(t.code);
        setName(prev => (prev.trim() ? prev : t.name ?? ''));
      })
      .catch(() => undefined)
      .finally(() => { if (!dead) setLoaded(true); });
    return () => { dead = true; };
  }, []);
  const coverRef = useRef<HTMLInputElement>(null);

  const logoUrl = user?.tenant?.logoUrl ?? null;
  const coverUrl = user?.tenant?.coverUrl ?? null;

  /** 바꾼 것을 화면에 바로 반영한다. 서버가 진짜 무엇을 들고 있는지로 다시 맞춘다. */
  const refresh = async () => {
    try {
      login(await fetchMe());
    } catch {
      /* 못 받아 와도 저장 자체는 끝났다 — 다음 새로고침에 맞춰진다 */
    }
  };

  const run = async (key: string, fn: () => Promise<void>, done: string) => {
    setBusy(key);
    setError(null);
    setSaved(null);
    try {
      await fn();
      await refresh();
      setSaved(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '바꾸지 못했습니다. 잠시 후 다시 해 주세요.');
    } finally {
      setBusy(null);
    }
  };

  const upload = (field: 'logo' | 'cover', file: File) =>
    run(field, async () => {
      const form = new FormData();
      form.append('file', file);
      await api(`/tenant/branding/${field}`, { method: 'POST', formData: form });
    }, field === 'logo' ? '로고를 바꿨습니다.' : '대문 사진을 바꿨습니다.');

  const clear = (field: 'logoUrl' | 'coverUrl') =>
    run(field, async () => {
      await api('/tenant/branding/clear', { method: 'POST', body: { field } });
    }, '기본 모습으로 되돌렸습니다.');

  /*
    화면 맨 위에 직접 건다(포털).

    이 모달은 TopBar 안의 내 메뉴에서 열리는데, TopBar 에 backdrop-blur 가 걸려 있다.
    backdrop-filter 가 걸린 요소는 그 안의 position:fixed 의 기준이 되어 버려서,
    화면 전체가 아니라 **헤더 띠 안쪽**에 갇힌다 — 머리글 한 줄만 보이고 입력칸은
    잘려서 글씨도 못 친다. body 에 직접 걸어야 화면 기준이 된다.
  */
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">상사 설정</h3>
            <p className="text-[11px] text-slate-500">
              직원들이 보는 상호와 그림을 바꿉니다.
              {/* 발주사 코드 — 검차 목록이 어느 상사 것으로 오는지 가리는 열쇠다 */}
              {shopCode ? <span className="ml-1 font-mono text-slate-400">({shopCode})</span> : null}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
            <X size={18} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">{error}</p>}
          {saved && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">{saved}</p>}

          <section>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <Building2 size={13} /> 상호
            </label>
            <div className="flex gap-2">
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={40}
                placeholder="예) 애니원모터스"
                className="flex-1 rounded-xl bg-white px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
              <button
                onClick={() => void run('name', async () => {
                  await api('/tenant/branding', { method: 'PATCH', body: { name: name.trim() } });
                }, '상호를 바꿨습니다.')}
                disabled={busy !== null || !loaded || !name.trim()}
                className="rounded-xl bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {busy === 'name' ? <Loader2 size={14} className="animate-spin" /> : '저장'}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-400">
              왼쪽 위와 결재·사고보고서 같은 서류에 이 이름이 찍힙니다.
            </p>
          </section>

          <PhotoRow
            label="로고"
            hint="왼쪽 위 네모 안에 들어갑니다. 정사각형에 가까운 PNG가 가장 깔끔합니다 (2MB까지)."
            url={logoUrl}
            preview={<img src={logoUrl ?? ''} alt="" className="h-12 w-12 rounded-xl object-contain ring-1 ring-slate-200" />}
            busy={busy === 'logo' || busy === 'logoUrl'}
            inputRef={logoRef}
            onPick={f => void upload('logo', f)}
            onClear={() => void clear('logoUrl')}
          />

          <PhotoRow
            label="홈 대문 사진"
            hint="홈 화면 맨 위 띠에 깔립니다. 가로로 긴 사진이 어울립니다 (8MB까지)."
            url={coverUrl}
            preview={<img src={coverUrl ?? ''} alt="" className="h-16 w-28 rounded-xl object-cover ring-1 ring-slate-200" />}
            busy={busy === 'cover' || busy === 'coverUrl'}
            inputRef={coverRef}
            onPick={f => void upload('cover', f)}
            onClear={() => void clear('coverUrl')}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PhotoRow({
  label, hint, url, preview, busy, inputRef, onPick, onClear,
}: {
  label: string;
  hint: string;
  url: string | null;
  preview: React.ReactNode;
  busy: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (file: File) => void;
  onClear: () => void;
}) {
  return (
    <section>
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-700">
        <ImageIcon size={13} /> {label}
      </p>
      <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
        {url ? preview : (
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-white text-[10px] font-semibold text-slate-400 ring-1 ring-slate-200">
            기본
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[11px] leading-snug text-slate-500">{hint}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              // 같은 파일을 다시 고를 수 있게 비운다 — 안 비우면 두 번째부터 아무 일도 안 일어난다
              e.target.value = '';
              if (f) onPick(f);
            }}
          />
          <button
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300 disabled:opacity-40"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} 올리기
          </button>
          {url && (
            <button
              onClick={onClear}
              disabled={busy}
              className="rounded-lg bg-white p-1.5 text-slate-400 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200 disabled:opacity-40"
              title="기본으로 되돌리기"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
