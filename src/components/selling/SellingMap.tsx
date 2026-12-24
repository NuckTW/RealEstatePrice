'use client'

import { useEffect, useRef, useState } from 'react'
import type * as L from 'leaflet'
import type { Bounds } from '@/components/map/types'
import { MAP_STATUSES, STATUS_META, type SellingProject, type SellingStatus } from '@/lib/selling'

/** 這個縮放層級以上直接顯示案名 */
const NAME_MIN_ZOOM = 15

export interface LatLon { lat: number; lon: number }

interface Props {
  projects: SellingProject[]
  loading: boolean
  /** 選取後地圖下方被面板蓋住的比例（手機半開 0.52，桌機 0） */
  covered: number
  selectedKey: string | null
  hoverKey: string | null
  /** 每次要求定位就 +1，重複點同一案也會再飛一次 */
  focusNonce: number
  /** 調整位置中的草稿；null＝沒有在調整 */
  draft: LatLon | null
  onDraft: (p: LatLon) => void
  onSelect: (key: string) => void
  onViewportChange: (b: Bounds) => void
}

type Located = SellingProject & { lat: number; lon: number }

/** 看得到的那一段（工具列以下、面板以上）的中線，離容器頂端多少 px */
const TOOLBAR_H = 100
const visibleMidY = (h: number, covered: number) => (covered ? (TOOLBAR_H + h * (1 - covered)) / 2 : h / 2)

/** 單一建案：實心＝高信心或人工確認，空心＝推估；✓＝人工確認過，！＝需重新確認 */
function chipHtml(p: SellingProject): string {
  const m = STATUS_META[p.status]
  const solid = p.confidence === 'high'
  const style = solid ? `background:${m.color};border-color:#fff;color:#fff` : `background:#fff;border-color:${m.color};color:${m.color}`
  const flag = p.recheck ? '<i class="sm-flag sm-flag-warn">!</i>' : p.review?.status ? '<i class="sm-flag">✓</i>' : ''
  return `<div class="sm-chip${p.status === 'unsure' ? ' sm-dash' : ''}" style="${style}">${m.short}${flag}</div>`
}

/** 群集：外圈依各狀態案數分段上色 */
function clusterHtml(ps: SellingProject[]): string {
  const n = new Map<SellingStatus, number>()
  for (const p of ps) n.set(p.status, (n.get(p.status) ?? 0) + 1)
  let at = 0
  const stops = MAP_STATUSES.filter(s => n.has(s)).map(s => {
    const from = at
    at += (n.get(s)! / ps.length) * 360
    return `${STATUS_META[s].color} ${from.toFixed(1)}deg ${at.toFixed(1)}deg`
  })
  return `<div class="sm-cluster" style="background:conic-gradient(${stops.join(',')})"><b>${ps.length}</b></div>`
}

export default function SellingMap(props: Props) {
  const { projects, loading, selectedKey, hoverKey, focusNonce, draft } = props
  const editing = draft != null

  const boxRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const LRef = useRef<typeof L | null>(null)
  const clusterRef = useRef<L.LayerGroup | null>(null)
  const markers = useRef(new Map<string, L.Marker>())
  const draftRef = useRef<L.Marker | null>(null)
  const reapply = useRef<() => void>(() => {})
  /** 飛到某一案之前的地圖範圍；回清單時飛回來。使用者自己拖過地圖就不再記 */
  const before = useRef<{ center: L.LatLng; zoom: number } | null>(null)
  const emitRef = useRef<() => void>(() => {})
  const [ready, setReady] = useState(false)

  // callback 從 ref 讀最新值，Leaflet 事件只綁一次
  const cb = useRef(props)
  useEffect(() => { cb.current = props })

  /* ── 初始化 ── */
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const Lx = (await import('leaflet')).default as typeof L
      await import('leaflet.markercluster')
      if (cancelled || !boxRef.current || mapRef.current) return
      for (const [id, href] of [
        ['leaflet-css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'],
        ['cluster-css', 'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css'],
      ]) {
        if (!document.getElementById(id)) {
          const l = document.createElement('link')
          l.id = id; l.rel = 'stylesheet'; l.href = href
          document.head.appendChild(l)
        }
      }
      const map = Lx.map(boxRef.current, { zoomControl: false }).setView([23.05, 120.24], 11)
      Lx.control.zoom({ position: 'bottomright' }).addTo(map)
      Lx.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 19 }).addTo(map)
      const emit = () => {
        const b = map.getBounds()
        boxRef.current?.toggleAttribute('data-names', map.getZoom() >= NAME_MIN_ZOOM)
        cb.current.onViewportChange({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() })
      }
      map.on('moveend', emit)
      map.on('dragstart', () => { before.current = null })
      emitRef.current = emit
      LRef.current = Lx
      mapRef.current = map
      emit()
      setReady(true)
    })()
    return () => { cancelled = true }
  }, [])
  useEffect(() => () => { mapRef.current?.remove(); mapRef.current = null }, [])

  /* ── 建案標記 ── */
  useEffect(() => {
    const map = mapRef.current, Lx = LRef.current
    if (!ready || !map || !Lx) return
    if (clusterRef.current) map.removeLayer(clusterRef.current)
    markers.current.clear()
    const dataOf = new WeakMap<L.Marker, SellingProject>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cluster = (Lx as any).markerClusterGroup({
      maxClusterRadius: 44,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: true,      // 同一塊基地分期推案時座標相同，放到最大再展開
      disableClusteringAtZoom: 17,
      iconCreateFunction: (c: { getAllChildMarkers: () => L.Marker[] }) => Lx.divIcon({
        html: clusterHtml(c.getAllChildMarkers().map(m => dataOf.get(m)!).filter(Boolean)),
        className: '', iconSize: Lx.point(42, 42),
      }),
    }) as L.LayerGroup
    for (const p of projects.filter((x): x is Located => x.lat != null && x.lon != null)) {
      const mk = Lx.marker([p.lat, p.lon], {
        icon: Lx.divIcon({ html: chipHtml(p), className: '', iconSize: Lx.point(26, 26), iconAnchor: Lx.point(13, 13) }),
        title: `${p.project_name}（${STATUS_META[p.status].label}）`, keyboard: true,
      })
      // 案名來自外部資料：用文字節點放進 tooltip，不當 HTML 解析
      const name = document.createElement('span')
      name.textContent = p.project_name
      mk.bindTooltip(name, { permanent: true, direction: 'right', offset: [12, 0], className: 'sm-name' })
      mk.on('click', () => {
        cb.current.onSelect(p.project_key)
        // 手機：點到的標記若會被半開的面板蓋住，把地圖往上推
        const { covered } = cb.current
        const h = map.getSize().y, y = map.latLngToContainerPoint(mk.getLatLng()).y
        if (covered && y > h * (1 - covered) - 30) map.panBy([0, y - visibleMidY(h, covered)])
      })
      dataOf.set(mk, p)
      markers.current.set(p.project_key, mk)
      mk.addTo(cluster)
    }
    map.addLayer(cluster)
    clusterRef.current = cluster
    cluster.on('animationend', () => reapply.current())
    reapply.current()
  }, [ready, projects])

  /* ── 選取與滑鼠停留 ── */
  useEffect(() => {
    const apply = () => {
      boxRef.current?.querySelectorAll('.is-hl, .is-hover').forEach(el => el.classList.remove('is-hl', 'is-hover'))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cluster = clusterRef.current as any
      const mark = (key: string | null, cls: string) => {
        const mk = key ? markers.current.get(key) : null
        if (!mk) return
        const shown = (cluster?.getVisibleParent?.(mk) ?? mk) as L.Marker   // 被收進群集時標在群集上
        shown.getElement?.()?.firstElementChild?.classList.add(cls)
      }
      mark(selectedKey, 'is-hl')
      mark(hoverKey, 'is-hover')
    }
    reapply.current = apply
    apply()
    const map = mapRef.current
    map?.on('zoomend', apply)
    return () => { map?.off('zoomend', apply) }
  }, [ready, selectedKey, hoverKey, projects])

  /* ── 飛到選取的建案 ── */
  useEffect(() => {
    const map = mapRef.current
    const key = cb.current.selectedKey
    if (!ready || !map || !key || !focusNonce) return
    const mk = markers.current.get(key)
    if (!mk) return
    before.current ??= { center: map.getCenter(), zoom: map.getZoom() }
    const zoom = Math.max(map.getZoom(), 16)
    const h = map.getSize().y
    const target = map.project(mk.getLatLng(), zoom).add([0, h / 2 - visibleMidY(h, cb.current.covered)])
    map.setView(map.unproject(target, zoom), zoom)
  }, [ready, focusNonce])

  /* ── 回清單：回到原本的範圍（沒有飛過就照目前範圍重算清單） ── */
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || selectedKey) return
    const v = before.current
    before.current = null
    if (v) map.setView(v.center, v.zoom, { animate: false })
    else emitRef.current()
  }, [ready, selectedKey])

  /* ── 調整位置：拖曳圖釘或點地圖 ── */
  useEffect(() => {
    const map = mapRef.current, Lx = LRef.current
    if (!ready || !map || !Lx || !editing) return
    const start = cb.current.draft!
    const pin = Lx.marker([start.lat, start.lon], {
      draggable: true, zIndexOffset: 2000,
      icon: Lx.divIcon({ html: '<div class="sm-pin"></div>', className: '', iconSize: Lx.point(28, 28), iconAnchor: Lx.point(14, 28) }),
    }).addTo(map)
    const send = (ll: L.LatLng) => cb.current.onDraft({ lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6) })
    pin.on('dragend', () => send(pin.getLatLng()))
    const onClick = (e: L.LeafletMouseEvent) => { pin.setLatLng(e.latlng); send(e.latlng) }
    map.on('click', onClick)
    map.getContainer().style.cursor = 'crosshair'
    map.setView([start.lat, start.lon], Math.max(map.getZoom(), 17))
    draftRef.current = pin
    return () => { map.off('click', onClick); map.removeLayer(pin); draftRef.current = null; map.getContainer().style.cursor = '' }
  }, [ready, editing])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={boxRef} className="sm-map" style={{ position: 'absolute', inset: 0, background: 'var(--bg-sunken)' }} />
      {loading && (
        <div role="status" style={{ position: 'absolute', left: '50%', top: '45%', transform: 'translateX(-50%)', zIndex: 1000, padding: '6px 14px',
          borderRadius: 999, background: 'var(--surface-overlay)', border: '1px solid var(--border-control)', boxShadow: 'var(--shadow-pop)',
          fontSize: 'var(--text-xs)', color: 'var(--text-default)' }}>載入在售建案…</div>
      )}
      <style>{`
        /* 標記是固定尺寸的圖形，字級刻意不跟 --font-scale 縮放 */
        .sm-chip { position:relative; width:26px; height:26px; border-radius:50%; border:2.5px solid; display:flex; align-items:center; justify-content:center;
          font:700 12px/1 var(--font-sans); box-shadow:0 1px 4px rgba(0,0,0,.4); cursor:pointer; transition:transform .12s; }
        .sm-chip.sm-dash { border-style:dashed; }
        .sm-flag { position:absolute; top:-7px; right:-8px; width:14px; height:14px; border-radius:50%; background:#1f8f82; color:#fff; border:1.5px solid #fff;
          font:700 9px/11px var(--font-sans); text-align:center; font-style:normal; }
        .sm-flag-warn { background:#c47a12; }
        .sm-cluster { width:42px; height:42px; border-radius:50%; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 8px rgba(0,0,0,.35); cursor:pointer; transition:transform .12s; }
        .sm-cluster b { width:31px; height:31px; border-radius:50%; background:#fff; color:#2a1f10; display:flex; align-items:center; justify-content:center; font:700 13px/1 var(--font-mono); }
        .sm-pin { width:28px; height:28px; border-radius:50% 50% 50% 0; transform:rotate(-45deg); background:var(--accent); border:3px solid #fff; box-shadow:0 2px 8px rgba(0,0,0,.5); cursor:grab; }
        .sm-name { background:rgba(255,255,255,.94) !important; color:#2a1f10 !important; border:none !important; border-radius:6px !important; padding:2px 6px !important;
          font:600 11px/1.3 var(--font-sans) !important; box-shadow:0 1px 4px rgba(0,0,0,.3) !important; display:none; }
        .sm-name::before { display:none; }
        .sm-map[data-names] .sm-name { display:block; }
        .sm-map .is-hl { outline:3px solid var(--accent); outline-offset:2px; }
        .sm-map .is-hover { transform:scale(1.25); outline:3px solid var(--accent); outline-offset:2px; }
        .sm-map.leaflet-container { font-family:var(--font-sans); }
        @media (max-width: 767px) { .sm-map .leaflet-bottom { bottom:calc(var(--sheet-peek) - 2px); } }
      `}</style>
    </div>
  )
}
