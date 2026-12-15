import { useEffect, useRef, useState } from 'react';

/**
 * 지도 — 차가 어디 있고 평가사가 어디 있는지.
 *
 * 카카오 지도를 쓰지 않는다. 카카오 지도 SDK 는 **도메인마다 JS 키를 등록**해야 해서,
 * 상사가 늘어날 때마다 카비어가 카카오 개발자 콘솔에 들어가야 한다. Leaflet 은 열쇠가
 * 없고, 카비어 관리자 지도도 이미 같은 것을 쓴다.
 *
 * 라이브러리는 번들에 넣지 않고 쓸 때 CDN 에서 받아 온다 — 지도를 안 여는 사람이
 * 대부분인데 모두에게 150KB 를 지우지 않으려고.
 */

declare global {
  interface Window {
    L?: any;
  }
}

export interface MapPin {
  id: string;
  lat: number;
  lng: number;
  label: string;
  sub?: string;
  /** car = 차가 있는 곳, driver = 평가사 */
  kind: 'car' | 'driver';
  /** 눌렀을 때 */
  onClick?: () => void;
}

const CSS_ID = 'leaflet-css';
const JS_ID = 'leaflet-js';

/** 한 번만 받아 온다. 여러 지도가 동시에 떠도 요청은 한 번. */
let loading: Promise<void> | null = null;

function loadLeaflet(): Promise<void> {
  if (window.L) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    if (!document.getElementById(CSS_ID)) {
      const css = document.createElement('link');
      css.id = CSS_ID;
      css.rel = 'stylesheet';
      css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(css);
    }
    const existing = document.getElementById(JS_ID);
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('지도를 받지 못했습니다.')));
      return;
    }
    const js = document.createElement('script');
    js.id = JS_ID;
    js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    js.onload = () => resolve();
    js.onerror = () => reject(new Error('지도를 받지 못했습니다.'));
    document.head.appendChild(js);
  });
  return loading;
}

/** 핀 — 글자가 들어간 동그라미. 기본 마커 그림은 따로 받아야 해서 쓰지 않는다. */
function pinIcon(L: any, kind: 'car' | 'driver', text: string) {
  const bg = kind === 'car' ? '#4f46e5' : '#059669';
  return L.divIcon({
    className: '',
    html:
      `<span style="display:flex;align-items:center;justify-content:center;` +
      `width:26px;height:26px;border-radius:999px;background:${bg};color:#fff;` +
      `font:700 11px/1 system-ui;box-shadow:0 1px 4px rgba(0,0,0,.35);` +
      `border:2px solid #fff">${text}</span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

export default function InspectionMap({ pins, height = 320 }: { pins: MapPin[]; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const layer = useRef<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let dead = false;
    loadLeaflet().then(
      () => { if (!dead) setReady(true); },
      (e: Error) => { if (!dead) setError(e.message); },
    );
    return () => { dead = true; };
  }, []);

  // 지도 만들기 — 한 번만
  useEffect(() => {
    if (!ready || !box.current || map.current) return;
    const L = window.L;
    map.current = L.map(box.current, { attributionControl: false }).setView([36.6, 127.9], 7);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, [ready]);

  // 핀 다시 찍기
  useEffect(() => {
    if (!ready || !map.current || !layer.current) return;
    const L = window.L;
    layer.current.clearLayers();
    const live = pins.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    live.forEach(p => {
      const m = L.marker([p.lat, p.lng], { icon: pinIcon(L, p.kind, p.kind === 'car' ? '차' : '평') })
        .addTo(layer.current)
        .bindTooltip(`${p.label}${p.sub ? ` · ${p.sub}` : ''}`, { direction: 'top' });
      if (p.onClick) m.on('click', p.onClick);
    });
    if (live.length === 1) {
      map.current.setView([live[0].lat, live[0].lng], 14);
    } else if (live.length > 1) {
      map.current.fitBounds(L.latLngBounds(live.map(p => [p.lat, p.lng])), { padding: [30, 30], maxZoom: 15 });
    }
  }, [pins, ready]);

  const plotted = pins.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng)).length;

  if (error) {
    return (
      <div className="flex items-center justify-center rounded-2xl bg-slate-50 text-xs text-slate-400" style={{ height }}>
        {error}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl ring-1 ring-slate-200">
      <div ref={box} style={{ height }} className="w-full bg-slate-100" />
      {/*
        찍히지 않은 핀이 있으면 그 수를 적는다. 말없이 빼면 "왜 내 차가 지도에 없지"가
        남는다 — 주소에서 좌표를 못 뽑았거나 평가사 위치가 오래된 경우다.
      */}
      {plotted < pins.length && (
        <p className="bg-slate-50 px-3 py-1.5 text-[11px] text-slate-400">
          {pins.length - plotted}건은 위치를 몰라 지도에 없습니다.
        </p>
      )}
    </div>
  );
}
