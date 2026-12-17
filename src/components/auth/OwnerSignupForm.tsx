import { useRef, useState } from 'react';
import { ArrowLeft, Check, Paperclip, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { isValidBizNumber } from '../../lib/bizNumber';
import { alertSuccess } from '../../lib/alert';

interface Props {
  onBack: () => void;
}

const PHONE_PATTERN = /^[0-9-]{9,20}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 서버의 MAX_LICENSE_SIZE 와 같은 값. 여기서 먼저 걸러 주면 6MB를 헛되게 올리지 않는다. */
const MAX_LICENSE_SIZE = 6 * 1024 * 1024;

/**
 * 무료로 주는 것.
 *
 * 전에는 "사용료는 없습니다" 한 줄만 있었다. 그러면 공짜라는 건 알겠는데 **무엇이**
 * 공짜인지는 알 수 없어서, 대표님은 신청을 누를 근거가 없다.
 * 켜 드리는 모듈을 그대로 적는다 — tenant.const.ts 의 V1_MODULES 와 같은 목록이다.
 */
const FREE_MODULES = [
  '출퇴근 관리',
  '업무 일지',
  '결재 관리',
  '상담 관리',
  '사내 게시판',
  '메시지',
  '차량 관리',
];

/**
 * 상사 개설 신청.
 *
 * 직원 가입과 다른 일이다. 직원은 이미 열려 있는 상사에 들어오지만, 여기는 상사 자체가
 * 아직 없다 — 대표님이 "우리 상사도 열어 달라"고 남기는 자리다.
 *
 * 아이디·비밀번호를 받지 않는다. 여기서 계정이 생기지 않기 때문이다. 받아 둘 곳도 없는
 * 비밀번호를 입력시키면, 로그인되는 줄 알고 기다리시게 된다.
 *
 * 사업자등록증과 세금계산서 이메일은 **여기서** 받는다. 프로그램은 무료지만 검차는 돈을
 * 받는데, 개설 때 안 받아 두면 첫 검차가 끝난 뒤에 다시 전화해서 물어야 한다.
 *
 * 누르면 상사가 열리는 것처럼 보이지 않게 말을 고른다 — 지금은 사람이 확인하고 손으로
 * 연다. 상사마다 데이터가 섞이지 않게 하는 작업이 끝나기 전까지는 그래야 한다.
 */
export default function OwnerSignupForm({ onBack }: Props) {
  const [shopName, setShopName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [bizNumber, setBizNumber] = useState('');
  const [taxEmail, setTaxEmail] = useState('');
  const [license, setLicense] = useState<File | null>(null);
  const [region, setRegion] = useState('');
  const [headcount, setHeadcount] = useState('');
  const [memo, setMemo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pickLicense = (file: File | null) => {
    if (file && file.size > MAX_LICENSE_SIZE) {
      setError('사업자등록증 파일이 너무 큽니다. 6MB 이하로 올려 주세요.');
      return;
    }
    setLicense(file);
    setError(null);
  };

  const submit = async () => {
    if (!shopName.trim()) return setError('상사 이름을 입력해 주세요.');
    if (!ownerName.trim()) return setError('대표자 성함을 입력해 주세요.');
    if (!PHONE_PATTERN.test(phone.trim())) return setError('연락처를 숫자와 - 로 입력해 주세요.');
    /*
      사업자등록번호는 **국세청 검증식까지** 본다. - 를 넣든 말든 받는다.

      열 자리만 세면 한 자리 오타가 그대로 통과한다. 이 번호는 나중에 상사를 가리키는
      열쇠가 돼서(소속 연결·세금계산서), 틀리면 상사는 멀쩡히 열리고 몇 주 뒤에
      직원분이 카카오로 들어오려다 소속이 안 붙는다. 그때는 아무도 번호를 의심하지 않는다.
    */
    if (!isValidBizNumber(bizNumber)) {
      return setError('사업자등록번호를 다시 확인해 주세요. 사업자등록증에 적힌 열 자리 그대로 넣어 주시면 됩니다.');
    }
    if (!license) return setError('사업자등록증 사본을 첨부해 주세요.');
    if (!EMAIL_PATTERN.test(taxEmail.trim())) {
      return setError('세금계산서 받을 이메일을 정확히 입력해 주세요.');
    }

    setBusy(true);
    setError(null);
    try {
      // multipart 로 보낸다 — 사업자등록증이 같이 가야 해서 JSON 으로는 안 된다.
      const form = new FormData();
      form.set('shopName', shopName.trim());
      form.set('ownerName', ownerName.trim());
      form.set('phone', phone.trim());
      form.set('bizNumber', bizNumber.trim());
      form.set('taxEmail', taxEmail.trim());
      if (region.trim()) form.set('region', region.trim());
      if (headcount) form.set('headcount', headcount);
      if (memo.trim()) form.set('memo', memo.trim());
      form.set('bizLicense', license);

      await api('/auth/owner-signup', {
        method: 'POST',
        formData: form,
        // 401이어도 로그인 화면으로 튕기지 않게 — 여기가 이미 로그인 전이다.
        skipAuthRedirect: true,
      });
      await alertSuccess(
        '신청이 접수됐습니다',
        '사업자등록증까지 잘 받았습니다. 카비어에서 전화로 확인드린 뒤 상사를 열어 드립니다. ' +
          '상사가 열리면 대표님 계정을 먼저 만들어 드리고, 그다음부터 직원이 가입 신청을 할 수 있습니다.',
      );
      onBack();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '신청하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, node: React.ReactNode, hint?: string, required?: boolean) => (
    <div className="mb-3">
      <label className="mb-1 block text-xs font-semibold text-slate-500">
        {label}
        {required && <span className="ml-0.5 text-violet-500">*</span>}
      </label>
      {node}
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );

  const INPUT =
    'h-11 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-sm text-slate-900 outline-none transition ' +
    'placeholder:text-slate-400 focus:border-violet-500 focus:bg-white focus:ring-4 focus:ring-violet-500/10';

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      <button onClick={onBack} className="mb-3 flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-slate-600">
        <ArrowLeft size={13} /> 로그인으로
      </button>

      <h2 className="text-base font-bold text-slate-800">상사 개설 신청</h2>
      <p className="mt-1 mb-4 text-xs leading-relaxed text-slate-500">
        <b>대표님·사무장님</b>이 신청하시는 자리입니다.
        <br />
        확인 전화를 드린 뒤 상사를 열어 드립니다 — 지금은 한 곳씩 직접 열고 있어서
        신청하신 그 자리에서 바로 만들어지지는 않습니다.
      </p>

      {/* 무엇이 무료인지 적어 둔다. "사용료 없습니다"만 있으면 공짜라는 것만 알고 끝난다 */}
      <div className="mb-5 rounded-xl border border-violet-100 bg-violet-50/60 p-3.5">
        <p className="mb-2 text-xs font-bold text-violet-900">프로그램 사용료 0원 — 이게 다 들어갑니다</p>
        <ul className="mb-2.5 grid grid-cols-2 gap-x-2 gap-y-1">
          {FREE_MODULES.map(m => (
            <li key={m} className="flex items-center gap-1 text-[11.5px] text-violet-800">
              <Check size={12} className="shrink-0 text-violet-500" /> {m}
            </li>
          ))}
        </ul>
        <p className="text-[11px] leading-relaxed text-violet-700/80">
          직원 수·사용 기간 제한 없습니다. 돈을 받는 건 <b>검차(차량 진단)</b> 하나뿐이고,
          쓰신 건수만 세금계산서로 청구합니다 — 안 맡기시면 0원입니다.
        </p>
      </div>

      {field('상사 이름', <input value={shopName} onChange={e => { setShopName(e.target.value); setError(null); }} placeholder="○○모터스" className={INPUT} />, undefined, true)}

      <div className="grid grid-cols-2 gap-3">
        {field('대표자 성함', <input value={ownerName} onChange={e => { setOwnerName(e.target.value); setError(null); }} placeholder="홍길동" className={INPUT} />, undefined, true)}
        {field(
          '연락처',
          <input
            value={phone}
            onChange={e => { setPhone(e.target.value); setError(null); }}
            placeholder="010-0000-0000"
            inputMode="tel"
            className={INPUT}
          />,
          undefined,
          true,
        )}
      </div>

      {/* ── 세금계산서용 — 검차 청구서가 여기로 간다 ── */}
      {field(
        '사업자등록번호',
        <input value={bizNumber} onChange={e => { setBizNumber(e.target.value); setError(null); }} placeholder="000-00-00000" inputMode="numeric" className={INPUT} />,
        undefined,
        true,
      )}

      {field(
        '사업자등록증 사본',
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf"
            onChange={e => pickLicense(e.target.files?.[0] ?? null)}
            className="hidden"
          />
          {license ? (
            <div className="flex h-11 items-center gap-2 rounded-xl border border-violet-200 bg-violet-50/70 px-3.5">
              <Paperclip size={14} className="shrink-0 text-violet-500" />
              <span className="flex-1 truncate text-sm text-violet-900">{license.name}</span>
              <button
                type="button"
                onClick={() => { setLicense(null); if (fileRef.current) fileRef.current.value = ''; }}
                className="shrink-0 rounded-lg p-1 text-violet-400 transition hover:bg-violet-100 hover:text-violet-700"
                aria-label="첨부 취소"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex h-11 w-full items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-3.5 text-sm text-slate-500 transition hover:border-violet-400 hover:text-violet-600"
            >
              <Paperclip size={14} /> 사진 또는 PDF 선택
            </button>
          )}
        </>,
        '홈택스 PDF 또는 폰으로 찍은 사진 (6MB 이하)',
        true,
      )}

      {field(
        '세금계산서 받을 이메일',
        <input
          value={taxEmail}
          onChange={e => { setTaxEmail(e.target.value); setError(null); }}
          onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
          placeholder="tax@example.com"
          inputMode="email"
          className={INPUT}
        />,
        '검차를 맡기신 달에만 이 주소로 계산서가 갑니다',
        true,
      )}

      <div className="mt-1 grid grid-cols-2 gap-3">
        {field('단지·지역', <input value={region} onChange={e => setRegion(e.target.value)} placeholder="수원 권선구" className={INPUT} />)}
        {field(
          '직원 수',
          <select value={headcount} onChange={e => setHeadcount(e.target.value)} className={INPUT}>
            <option value="">선택 안 함</option>
            <option value="1-5">1~5명</option>
            <option value="6-15">6~15명</option>
            <option value="16-30">16~30명</option>
            <option value="31+">31명 이상</option>
          </select>,
        )}
      </div>

      {field(
        '하고 싶은 말',
        <textarea
          value={memo}
          onChange={e => setMemo(e.target.value)}
          rows={3}
          placeholder="지금 쓰시는 프로그램, 급한 것부터 알려주시면 그것부터 맞춰 드립니다."
          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-violet-500 focus:bg-white focus:ring-4 focus:ring-violet-500/10"
        />,
      )}

      {error && <p className="mb-2 text-xs font-medium text-red-500">{error}</p>}

      <button
        onClick={() => void submit()}
        disabled={busy}
        className="h-12 w-full rounded-xl bg-violet-600 text-[15px] font-bold text-white transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-violet-100 disabled:text-violet-400"
      >
        {busy ? '신청 중…' : '상사 개설 신청'}
      </button>

      <p className="mt-3 text-center text-[11px] leading-relaxed text-slate-400">
        급하시면 바로 전화 주셔도 됩니다 —{' '}
        <a href="tel:07041382017" className="font-semibold text-slate-500 underline-offset-2 hover:text-violet-600 hover:underline">
          070-4138-2017
        </a>
      </p>
    </div>
  );
}
