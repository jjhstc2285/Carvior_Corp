import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, RotateCcw, Trash2, UserMinus, Users2, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { alertError, alertSuccess, askYesNo, confirmDanger } from '../lib/alert';
import { useStore } from '../store';
import { useAuth } from '../authStore';
import { DEPARTMENTS, REFERRAL_TITLES, REFERRAL_TITLE_EMOJI, REFERRAL_TITLE_LABEL, type Employee } from '../types';
import EmployeeAvatar from './EmployeeAvatar';
import ReferralTitleBadge from './ReferralTitleBadge';

/**
 * 직원 관리 — 퇴사 처리와 복직.
 *
 * 서버에는 진작 있던 기능인데 부르는 화면이 없어서, 퇴사한 사람을 지우려면 DB를 직접
 * 만져야 했다. 사람이 나가고 들어오는 건 계속 있는 일이라 화면으로 뺀다.
 *
 * 지우는 게 아니라 '퇴사'로 표시한다. 출퇴근·정산·상담 기록이 그 사람을 가리키고 있어서
 * 실제로 지우면 이력이 통째로 날아간다. 퇴사 처리된 사람은 목록·담당자 고르기에서 빠진다.
 */
export default function EmployeeSettings() {
  const { refresh } = useStore();
  /* 카비어 운영자만 남을 운영자로 세울 수 있다 — 서버도 같은 걸 다시 본다 */
  const { user } = useAuth();
  const isOperator = user?.platformOperator === true;
  /*
    권한을 넘길 수 있는 사람 — 대표·사무장만(서버도 같은 걸 다시 본다).

    관리자 전원으로 열지 않은 까닭: 관리자가 넷보다 많은 상사가 있어서 의도보다 넓다.
    권한을 넘기는 일 자체가 권한이다.
  */
  const canGrant = ['대표', '사무장'].some(p => user?.position?.includes(p));
  const [rows, setRows] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * 방금 발급한 비밀번호.
   *
   * 서버가 해시만 들고 있어서 **이 화면에서만 볼 수 있다.** 새로고침하면 사라지고,
   * 다시 보려면 또 발급해야 한다. 그래서 닫는 건 사람이 직접 누르게 둔다.
   */
  const [issued, setIssued] = useState<{ name: string; loginId: string; tempPassword: string } | null>(null);

  /** 비밀번호를 잊은 직원에게 새 비밀번호를 지어 준다. */
  const resetPassword = async (employee: Employee) => {
    const yes = await askYesNo(
      `${employee.name}님 비밀번호를 새로 발급할까요?`,
      '지금 쓰던 비밀번호는 바로 못 쓰게 됩니다. 새 비밀번호를 본인에게 알려 주세요.',
      '발급',
      '그만두기',
    );
    if (!yes) return;

    setBusyId(employee.id);
    try {
      setIssued(
        await api<{ name: string; loginId: string; tempPassword: string }>(
          `/employees/${employee.id}/reset-password`,
          { method: 'POST', body: {} },
        ),
      );
      setError(null);
    } catch (e) {
      void alertError('발급하지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 퇴사자까지 봐야 복직시킬 수 있다.
      setRows(await api<Employee[]>('/employees?includeInactive=true'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '직원 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setActive = async (employee: Employee, active: boolean) => {
    setBusyId(employee.id);
    try {
      if (active) {
        await api(`/employees/${employee.id}`, { method: 'PATCH', body: { active: true } });
      } else {
        await api(`/employees/${employee.id}`, { method: 'DELETE' });
      }
      await load();
      // 담당자 고르기 같은 목록이 전역 상태를 보고 있어서 같이 받아둔다.
      await refresh();
      await alertSuccess(`${employee.name}님을 ${active ? '복직' : '퇴사'} 처리했습니다`);
    } catch (e) {
      void alertError('처리하지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * 직급을 고친다.
   *
   * 지금까지 글자로만 찍혀 있어 고칠 데가 없었다 — 승진하거나 잘못 적힌 직급을 바꾸려면
   * 손댈 자리가 없었다. 돈 장부(상조회비·부동산)를 직급으로 가르므로 틀린 채로 두면
   * 봐야 할 사람이 못 보거나 안 볼 사람이 본다.
   */
  /**
   * 아주 지운다 — 남긴 기록이 없을 때만.
   *
   * 지울 수 있는지는 서버가 센다. 화면에서 미리 세려면 상담·정산·출퇴근을 다 받아와야
   * 하는데, 그건 이 화면이 할 일이 아니다 — 눌러 보고 막히면 무엇에 걸렸는지 알려 준다.
   */
  const hardRemove = async (employee: Employee) => {
    const ok = await confirmDanger(
      `${employee.name}님을 아주 지울까요?`,
      '되돌릴 수 없습니다. 그동안 올린 상담·정산·매입은 그대로 남고 담당자만 (퇴사자)로 바뀝니다. ' +
        '본인 것만 있는 줄(전화번호·출퇴근·알림)은 같이 지워집니다.',
    );
    if (!ok) return;

    setBusyId(employee.id);
    try {
      const res = await api<{ moved: number }>(`/employees/${employee.id}/hard`, { method: 'DELETE' });
      await load();
      await alertSuccess(
        `${employee.name}님을 지웠습니다`,
        res?.moved ? `기록 ${res.moved}건은 담당자를 (퇴사자)로 바꿔 그대로 남겼습니다.` : undefined,
      );
    } catch (e) {
      await alertError('지우지 못했습니다', e instanceof Error ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * 카비어 운영자로 세우거나 내린다.
   *
   * 켤 때는 한 번 더 묻는다 — 그 순간부터 그 사람은 **남의 상사 자료**를 본다.
   * 상사 안의 권한(관리자/직원)과는 축이 달라서, 같은 무게로 다루면 안 된다.
   */
  const toggleOperator = async (employee: Employee) => {
    const on = !employee.platformOperator;
    if (on) {
      const ok = await askYesNo(
        `${employee.name}님을 카비어 운영자로 세울까요?`,
        '상사를 열고 닫을 수 있고, 모든 상사의 검차와 평가사 기록을 보게 됩니다.',
      );
      if (!ok) return;
    }
    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}/platform-operator`, { method: 'PATCH', body: { on } });
      await refresh();
      await load();
    } catch (e) {
      void alertError('바꾸지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * 차량 수정 권한을 넘기거나 거둔다.
   *
   * 켤 때 한 번 더 묻는다 — 그 순간부터 그 사람은 carvior.store 에 게시된 실제
   * 매물을 내리고, 진단비가 나가는 평가사를 부를 수 있다.
   *
   * 직급이 대표·사무장인 분께는 단추를 안 띄운다. 켜도 바뀌는 게 없는데(직급으로
   * 먼저 통과한다) 켜 두면 "이 사람만 권한이 있구나" 로 잘못 읽힌다.
   */
  const toggleVehicleEditor = async (employee: Employee) => {
    const on = !employee.vehicleEditor;
    if (on) {
      const ok = await askYesNo(
        `${employee.name}님께 차량 수정 권한을 넘길까요?`,
        '상사매물에서 판매완료를 찍고, 스마트옥션에 올리고, 평가사를 부르고, 차가 어디 가 있는지 적을 수 있게 됩니다. 진단비는 상사 청구에 올라갑니다.',
      );
      if (!ok) return;
    }
    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}/vehicle-editor`, { method: 'PATCH', body: { on } });
      await refresh();
      await load();
    } catch (e) {
      void alertError('바꾸지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const setPosition = async (employee: Employee, position: string) => {
    const next = position.trim();
    if (!next || next === employee.position) return;
    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}`, { method: 'PATCH', body: { position: next } });
      await refresh();
    } catch (e) {
      void alertError('직급을 바꾸지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  /** 알선팀 타이틀 — 실적으로 오르내리는 값이라 여기서 바로 바꾼다 */
  const setTitle = async (employee: Employee, referralTitle: string) => {
    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}`, { method: 'PATCH', body: { referralTitle } });
      await refresh();
    } catch (e) {
      void alertError('타이틀을 바꾸지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  const setDepartment = async (employee: Employee, department: string) => {
    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}`, {
        method: 'PATCH',
        body: {
          department: department || null,
          /*
            알선팀을 떠나면 타이틀도 같이 내린다.

            남겨 두면 광고팀 사람 이름 앞에 팀장 표가 붙은 채로 돌아다닌다 — 고칠 칸은
            알선팀일 때만 보이니 되돌릴 방법도 없다.
          */
          ...(department !== '알선팀' && employee.referralTitle ? { referralTitle: '' } : {}),
        },
      });
      await load();
      // 작업일지가 이 값으로 팀을 가르니 전역 목록도 같이 받아둔다.
      await refresh();
    } catch (e) {
      void alertError('팀을 바꾸지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  /**
   * 휴대번호 저장.
   *
   * 두 개인 분이 있어 쉼표로 여러 개를 받는다(본부장님·강예원 매니저님). 적힌 순서대로
   * 저장되고, 앞에 적은 번호가 대표 번호가 된다.
   * 칸을 벗어날 때만 저장한다 — 한 글자 칠 때마다 보내면 번호를 지우는 도중에도 저장된다.
   */
  const savePhones = async (employee: Employee, text: string) => {
    const phones = text
      .split(',')
      .map(p => p.trim())
      .filter(Boolean);
    if (phones.join(',') === employee.phones.join(',')) return;

    setBusyId(employee.id);
    try {
      await api(`/employees/${employee.id}`, { method: 'PATCH', body: { phones } });
      await load();
      // 연락망을 보는 다른 화면도 같이 받아둔다
      await refresh();
    } catch (e) {
      void alertError('번호를 저장하지 못했습니다', e instanceof ApiError ? e.message : '');
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const confirmLeave = async (employee: Employee) => {
    const ok = await confirmDanger(
      `${employee.name}님을 퇴사 처리할까요?`,
      '기록은 그대로 남고 목록과 담당자 선택에서만 빠집니다. 언제든 복직할 수 있습니다.',
      '퇴사 처리',
    );
    if (ok) await setActive(employee, false);
  };

  const working = rows.filter(e => e.active);
  const left = rows.filter(e => !e.active);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-1.5">
        <Users2 size={15} className="text-slate-500" />
        <p className="text-sm font-bold text-slate-700">직원 관리</p>
        <span className="text-xs text-slate-400">
          재직 {working.length}명{left.length > 0 && ` · 퇴사 ${left.length}명`}
        </span>
      </div>

      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500">{error}</p>}

      {/*
        방금 발급한 비밀번호 — 이 화면에서만 보인다.

        서버는 해시만 들고 있어서 새로고침하면 다시 볼 수 없다. 그래서 눈에 띄게 띄우고
        닫는 건 사람이 누르게 둔다. 닫기 전에 본인에게 알려 주면 된다.
      */}
      {issued && (
        <div className="mb-3 rounded-xl border-2 border-indigo-300 bg-indigo-50 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-bold text-indigo-900">{issued.name}님 새 비밀번호</p>
              <p className="mt-1 text-xs text-indigo-800">
                아이디 <b className="font-mono text-sm">{issued.loginId}</b>
                {' · '}
                비밀번호 <b className="font-mono text-sm">{issued.tempPassword}</b>
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-indigo-700">
                본인에게 알려 주세요. <b>이 비밀번호는 지금 화면에서만 보입니다</b> — 닫으면
                다시 볼 수 없고, 필요하면 또 발급하시면 됩니다.
                로그인하신 뒤 오른쪽 위 이름 &gt; 비밀번호 변경에서 본인이 바꾸시면 됩니다.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(`아이디 ${issued.loginId} / 비밀번호 ${issued.tempPassword}`)
                    .then(() => alertSuccess('복사했습니다'), () => undefined)
                }
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Copy size={13} /> 복사
              </button>
              <button
                onClick={() => setIssued(null)}
                className="rounded-lg p-1.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-600"
                aria-label="닫기"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {loading && <p className="py-6 text-center text-sm text-slate-400">불러오는 중…</p>}

      {!loading && (
        <>
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-500">
                  <th className="px-3 py-2 font-medium">이름</th>
                  <th className="px-3 py-2 font-medium">직급</th>
                  <th className="px-3 py-2 font-medium">휴대번호</th>
                  <th className="px-3 py-2 font-medium">팀</th>
                  <th className="px-3 py-2 font-medium">알선 타이틀</th>
                  <th className="px-3 py-2 font-medium">권한</th>
                  <th className="px-3 py-2 font-medium">차량 수정</th>
                  <th className="px-3 py-2 text-right font-medium">관리</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(e => (
                  <tr
                    key={e.id}
                    className={`border-b border-slate-50 last:border-0 ${e.active ? '' : 'bg-slate-50/60 text-slate-400'}`}
                  >
                    <td className="px-3 py-2 font-medium">
                      <span className="flex items-center gap-2">
                        <ReferralTitleBadge title={e.referralTitle} />
                        <EmployeeAvatar name={e.name} size={26} />
                        <span className={e.active ? '' : 'opacity-60'}>{e.name}</span>
                        {!e.active && (
                          <span className="rounded bg-slate-200 px-1 text-[10px] font-bold text-slate-500">퇴사</span>
                        )}
                      </span>
                    </td>
                    {/* 직급으로 갈리는 화면이 있다(상조회비·부동산) — 틀린 채로 두면 안 된다 */}
                    <td className="px-3 py-2">
                      <input
                        key={`pos-${e.id}-${e.position}`}
                        defaultValue={e.position}
                        onBlur={ev => void setPosition(e, ev.target.value)}
                        disabled={busyId === e.id}
                        list="employee-positions"
                        placeholder="매니저"
                        className="w-24 rounded-lg border border-slate-200 px-1.5 py-1 text-xs outline-none focus:border-indigo-400 disabled:opacity-50"
                      />
                    </td>
                    {/* 번호가 두 개인 분이 있어 쉼표로 받는다 */}
                    <td className="px-3 py-2">
                      <input
                        defaultValue={e.phones.join(', ')}
                        onBlur={ev => void savePhones(e, ev.target.value)}
                        disabled={busyId === e.id}
                        placeholder="010-0000-0000"
                        className={`w-48 rounded-lg border px-1.5 py-1 font-mono text-xs outline-none focus:border-indigo-400 disabled:opacity-50 ${
                          e.phones.length > 0 ? 'border-slate-200' : 'border-amber-300 bg-amber-50/60'
                        }`}
                      />
                    </td>
                    {/* 작업일지가 이 값으로 팀을 가른다 — 비어 있으면 본인 것만 보인다 */}
                    <td className="px-3 py-2">
                      <select
                        value={e.department ?? ''}
                        onChange={ev => void setDepartment(e, ev.target.value)}
                        disabled={busyId === e.id}
                        className={`rounded-lg border px-1.5 py-1 text-xs outline-none focus:border-indigo-400 disabled:opacity-50 ${
                          e.department ? 'border-slate-200' : 'border-amber-300 bg-amber-50/60'
                        }`}
                      >
                        <option value="">팀 없음</option>
                        {DEPARTMENTS.map(d => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    </td>
                    {/* 알선팀 안에서의 등급 — 이름 왼쪽에 붙고, 인센티브 정산이 이 값으로 팀장을 가른다 */}
                    <td className="px-3 py-2">
                      {/* 알선팀에만 다는 표다 — 팀이 아니면 고를 일이 없다 */}
                      {e.department === '알선팀' ? (
                        <select
                          value={e.referralTitle ?? ''}
                          onChange={ev => void setTitle(e, ev.target.value)}
                          disabled={busyId === e.id}
                          className="rounded-lg border border-slate-200 px-1.5 py-1 text-xs outline-none focus:border-indigo-400 disabled:opacity-50"
                        >
                          <option value="">없음</option>
                          {REFERRAL_TITLES.map(t => (
                            <option key={t} value={t}>
                              {REFERRAL_TITLE_EMOJI[t]} {REFERRAL_TITLE_LABEL[t]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[11px] text-slate-300" title="팀을 알선팀으로 바꾸면 고를 수 있습니다">
                          알선팀만
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {e.role === 'ADMIN' ? '관리자' : '직원'}
                      {/*
                        카비어 운영자 표시.

                        세우고 내리는 건 이미 운영자인 사람만 — 그래서 남들에게는 글자만
                        보이고 누를 수 없다. 숨기지 않는 이유는, 누가 남의 상사를 볼 수
                        있는지는 그 상사 사람들도 알아야 하기 때문이다.
                      */}
                      {isOperator ? (
                        <button
                          onClick={() => void toggleOperator(e)}
                          disabled={busyId === e.id}
                          title={
                            e.platformOperator
                              ? '카비어 운영자에서 내립니다 — 남의 상사를 못 보게 됩니다'
                              : '카비어 운영자로 세웁니다 — 전 상사를 가로질러 보게 됩니다'
                          }
                          className={`ml-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold disabled:opacity-50 ${
                            e.platformOperator
                              ? 'bg-indigo-600 text-white hover:bg-indigo-500'
                              : 'bg-slate-100 text-slate-400 hover:bg-slate-200'
                          }`}
                        >
                          카비어
                        </button>
                      ) : (
                        e.platformOperator && (
                          <span className="ml-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600">
                            카비어
                          </span>
                        )
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {/*
                        차량 수정 권한.

                        대표·사무장님은 직급으로 이미 통과하니 단추 대신 글자만 둔다 —
                        켜도 바뀌는 게 없는데 켜 두면 "이분만 권한이 있구나"로 읽힌다.
                      */}
                      {['대표', '사무장'].some(p => e.position?.includes(p)) ? (
                        <span className="rounded-md bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-400" title="직급으로 이미 할 수 있습니다">
                          직급
                        </span>
                      ) : canGrant ? (
                        <button
                          onClick={() => void toggleVehicleEditor(e)}
                          disabled={busyId === e.id}
                          title={
                            e.vehicleEditor
                              ? '차량 수정 권한을 거둡니다 — 상사매물이 보기 전용이 됩니다'
                              : '차량 수정 권한을 넘깁니다 — 판매완료·출품·평가사 부르기를 할 수 있게 됩니다'
                          }
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold disabled:opacity-50 ${
                            e.vehicleEditor
                              ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                              : 'bg-slate-100 text-slate-400 hover:bg-slate-200'
                          }`}
                        >
                          차량
                        </button>
                      ) : (
                        e.vehicleEditor && (
                          <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600">
                            차량
                          </span>
                        )
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {/*
                        비밀번호 재발급 — 아이디로 들어오는 사람에게만.

                        카카오·네이버로만 들어오는 사람에게는 비밀번호가 아예 없어서
                        눌러 봐야 할 게 없다. 본인 것은 서버가 막는다 — '비밀번호 변경'이
                        현재 비밀번호를 확인하고 바꾸는 제 길이다.
                      */}
                      {e.active && e.hasLoginId && (
                        <button
                          onClick={() => void resetPassword(e)}
                          disabled={busyId === e.id}
                          title="비밀번호를 잊었을 때 새로 발급합니다"
                          className="mr-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-50"
                        >
                          <KeyRound size={12} /> 비밀번호
                        </button>
                      )}
                      {e.active ? (
                        <button
                          onClick={() => void confirmLeave(e)}
                          disabled={busyId === e.id}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                        >
                          <UserMinus size={12} /> 퇴사 처리
                        </button>
                      ) : (
                        <button
                          onClick={() => void setActive(e, true)}
                          disabled={busyId === e.id}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          <RotateCcw size={12} /> 복직
                        </button>
                      )}
                      {/*
                        아주 지우기 — 퇴사한 사람에게만.

                        잘못 만든 계정이나 하루 만에 그만둔 사람까지 목록에 영영 남으면
                        누가 다니는지 세기가 어려워진다. 다만 남긴 기록이 하나라도 있으면
                        서버가 막는다 — 지우면 그 상담·정산의 담당자가 빈칸이 되고,
                        빈칸이 된 정산은 누가 올린 건지 영영 알 수 없다.
                      */}
                      {!e.active && (
                        <button
                          onClick={() => void hardRemove(e)}
                          disabled={busyId === e.id}
                          title="남긴 기록이 없으면 아주 지웁니다"
                          className="ml-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                        >
                          <Trash2 size={12} /> 지우기
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 자주 쓰는 직급 — 목록에 없으면 그냥 적는다 */}
            <datalist id="employee-positions">
              {['대표', '본부장', '사무장', '차장', '과장', '대리', '매니저', '주임', '사원'].map(p => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>

          <p className="mt-2 text-[11px] text-slate-400">
            <b>휴대번호</b>는 칸을 벗어나면 저장됩니다. 번호가 두 개면 쉼표로 나눠 적으세요 —
            앞에 적은 번호가 대표 번호가 됩니다.
            <br />
            <b>팀</b>은 작업일지를 나눠 보는 기준입니다 — 같은 팀끼리 서로의 일지가 보이고, 팀이 없으면 본인 것만 보입니다.
            <br />
            퇴사 처리해도 <b>기록은 지워지지 않습니다</b> — 출퇴근·정산·상담이 그 사람을 가리키고 있어서
            실제로 지우면 이력이 통째로 사라집니다. 목록과 담당자 선택에서만 빠집니다.
          </p>
        </>
      )}
    </div>
  );
}
