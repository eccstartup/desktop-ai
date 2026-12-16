import type { ReactNode } from 'react'
import { Mascot } from './Mascot'

export type CatEar = 'tri' | 'round' | 'tufted' | 'folded'

/** 一只猫的「品种档案」：配色、耳朵、五官颜色；花纹在 CatArt 里按 id 绘制。 */
export interface AvatarDef {
  id: string
  name: string
  base: string
  light: string
  dark: string
  muzzle: string
  inner: string
  eye: string | [string, string]
  nose: string
  line: string
  ear: CatEar
  fluffy?: boolean
  earFill?: string
  tail?: string
}

const CALICO_ORANGE = '#F2A24B'
const CALICO_DARK = '#493833'
const TORTIE_ORANGE = '#BF7638'
const SEAL_POINT = '#5A4035'
const RAGDOLL_POINT = '#9B8271'
const WHITE_FUR = '#FFFDF8'
const TUXEDO_WHITE = '#FFF9F0'

export const AVATARS: AvatarDef[] = [
  {
    id: 'xiaoyi',
    name: '橘猫',
    base: '#F3A24A',
    light: '#FFD79F',
    dark: '#D8792A',
    muzzle: '#FFE3BE',
    inner: '#F2B0A1',
    eye: '#78B24D',
    nose: '#E58A79',
    line: '#8C4A1E',
    ear: 'tri'
  },
  {
    id: 'xiaoqing',
    name: '三花猫',
    base: '#FDF7EC',
    light: '#FFFFFF',
    dark: '#E8DCC9',
    muzzle: WHITE_FUR,
    inner: '#F6B3AC',
    eye: '#E3A43B',
    nose: '#E88B80',
    line: '#8A6A56',
    ear: 'tri',
    tail: WHITE_FUR
  },
  {
    id: 'xiaopiao',
    name: '玳瑁猫',
    base: '#403433',
    light: '#5D4A45',
    dark: '#2A2120',
    muzzle: '#6E574F',
    inner: '#C9877A',
    eye: '#E8B23E',
    nose: '#D48B7E',
    line: '#F1D6C4',
    ear: 'tri'
  },
  {
    id: 'xiaohu',
    name: '缅因猫',
    base: '#A87249',
    light: '#DBB68A',
    dark: '#6C4325',
    muzzle: '#F2DCC0',
    inner: '#E0A394',
    eye: '#8BBC54',
    nose: '#C97F6C',
    line: '#613C20',
    ear: 'tufted',
    fluffy: true
  },
  {
    id: 'xiaosong',
    name: '布偶猫',
    base: '#FAF1E1',
    light: '#FFFFFF',
    dark: '#E4D3BD',
    muzzle: '#FFFCF5',
    inner: '#E9AFA9',
    eye: '#6FB6E4',
    nose: '#E89B93',
    line: '#8B7663',
    ear: 'tri',
    fluffy: true,
    earFill: RAGDOLL_POINT,
    tail: RAGDOLL_POINT
  },
  {
    id: 'xiaomi',
    name: '金渐层',
    base: '#E4B25C',
    light: '#FBE1AC',
    dark: '#C0893A',
    muzzle: '#FBE9C8',
    inner: '#EFB09E',
    eye: '#D98B2D',
    nose: '#D98B7E',
    line: '#8B5A20',
    ear: 'round'
  },
  {
    id: 'xiaozhu',
    name: '黑猫',
    base: '#2A2830',
    light: '#46414E',
    dark: '#19171D',
    muzzle: '#38333D',
    inner: '#6E5059',
    eye: '#7FD36B',
    nose: '#9C6E72',
    line: '#E9DFEA',
    ear: 'tri'
  },
  {
    id: 'xiaoying',
    name: '暹罗猫',
    base: '#F1E2CB',
    light: '#FFF6E9',
    dark: '#D7C1A1',
    muzzle: '#FFF8EE',
    inner: '#C68E7E',
    eye: '#6DB8E6',
    nose: '#8A6E60',
    line: '#6B5142',
    ear: 'tri',
    earFill: SEAL_POINT,
    tail: SEAL_POINT
  },
  {
    id: 'xiaobian',
    name: '异瞳白猫',
    base: '#FAF8F4',
    light: '#FFFFFF',
    dark: '#E6E1D9',
    muzzle: '#FFFFFF',
    inner: '#F5B5B1',
    eye: ['#5FB1E6', '#F0B043'],
    nose: '#F0A6A1',
    line: '#97887D',
    ear: 'tri',
    fluffy: true
  },
  {
    id: 'xiaofu',
    name: '英短蓝猫',
    base: '#8D99A8',
    light: '#B7C0CC',
    dark: '#6D7887',
    muzzle: '#A9B4C2',
    inner: '#D6A3A6',
    eye: '#E7A23C',
    nose: '#C58C8E',
    line: '#4F5A67',
    ear: 'round'
  },
  {
    id: 'xiaoge',
    name: '奶牛猫',
    base: '#2B2A30',
    light: '#47454F',
    dark: '#1B1A1E',
    muzzle: TUXEDO_WHITE,
    inner: '#D6A09C',
    eye: '#93C855',
    nose: '#E79C97',
    line: '#EFE6DC',
    ear: 'tri'
  },
  {
    id: 'xiaoxiao',
    name: '狸花猫',
    base: '#9A886A',
    light: '#D7C8AE',
    dark: '#5A4C39',
    muzzle: '#EFE3CE',
    inner: '#D9A89B',
    eye: '#86BB4C',
    nose: '#C98574',
    line: '#4B3D2B',
    ear: 'tri'
  },
  {
    id: 'xiaogui',
    name: '折耳猫',
    base: '#F2E5D0',
    light: '#FFF7EA',
    dark: '#D9C6AA',
    muzzle: '#FFFAF0',
    inner: '#E9B0A4',
    eye: '#E4A33D',
    nose: '#E89C90',
    line: '#907762',
    ear: 'folded',
    earFill: '#E7D4B7'
  },
  {
    id: 'xiaoying2',
    name: '银渐层',
    base: '#D7DAD7',
    light: '#F6F6F3',
    dark: '#9EA3A7',
    muzzle: '#F7F6F2',
    inner: '#E8B4B6',
    eye: '#79BC68',
    nose: '#D7968F',
    line: '#6C7277',
    ear: 'round'
  },
  {
    id: 'xiaotang',
    name: '豹猫',
    base: '#D39A54',
    light: '#F3D09C',
    dark: '#8A572B',
    muzzle: '#F5DFBE',
    inner: '#DFA58E',
    eye: '#86BC4D',
    nose: '#C88674',
    line: '#6D4524',
    ear: 'tri'
  }
]

const MAIN_AVATAR = 'zhiliao'
const MAIN_NAME = '知了'

export function avatarDef(id: string): AvatarDef {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0]
}

export function avatarLabel(id: string): string {
  return id === MAIN_AVATAR ? MAIN_NAME : avatarDef(id).name
}

/* ------------------------------ 图形基础 ------------------------------ */

const HEAD_PATH =
  'M13 29 C13 17 21 11.2 32 11.2 C43 11.2 51 17 51 29 C51 38 44.2 46 32 46.6 C19.8 46 13 38 13 29 Z'
const BODY_PATH =
  'M16.5 59 C16 49.5 21.5 42.5 32 42.5 C42.5 42.5 48 49.5 47.5 59 Z'
const TAIL_PATH =
  'M45 56.6 C54.4 58.6 60.2 52.6 57.4 45.2 C56.2 42.2 53.6 40.8 51.2 41.4'

const EAR_SHAPES: Record<CatEar, { outer: string; inner: string }> = {
  tri: {
    outer:
      'M14.6 25 C13.4 20.2 12.2 14.4 12.5 10.6 C12.7 8.8 14.2 8 16 8.8 C20.2 10.6 24.2 13 27.4 15.6 Z',
    inner:
      'M15.8 20.2 C15.2 16.2 15 12.8 15.5 10.9 C18.6 12.7 21.8 14.8 24.6 16.8 Z'
  },
  round: {
    outer:
      'M15 25 C13.8 20.4 13.2 15.2 13.6 12.4 C13.9 10.6 15.4 9.8 17 10.4 C20.8 11.8 24.4 14 27.2 16.4 Z',
    inner:
      'M16 20.4 C15.4 17 15.4 14.2 15.9 12.8 C18.4 14 21.4 16 24.4 18 Z'
  },
  tufted: {
    outer:
      'M14 25.2 C12.2 19.6 10.8 13.2 11 8.4 C11.2 6.4 12.8 5.8 14.4 6.8 C18.8 9.6 23.6 12.8 27.4 15.4 Z',
    inner:
      'M15.4 20 C14.4 15.4 14 11.8 14.2 9.4 C17.4 11.6 20.8 14 23.6 16.2 Z'
  },
  folded: {
    outer:
      'M13.2 22 C9.8 16.4 12.4 11 18.4 11.6 C22.8 12.1 25.8 14.4 27.4 17.6 C23.4 22.4 17.3 24.2 13.2 22 Z',
    inner:
      'M15.6 19.4 C14.2 16.2 15.8 14 18.8 14.6 C21 15.1 22.8 16.4 24 18.2 C21.2 20.6 17.7 20.9 15.6 19.4 Z'
  }
}

function CatEars({
  def,
  leftFill,
  rightFill
}: {
  def: AvatarDef
  leftFill: string
  rightFill: string
}) {
  const shapes = EAR_SHAPES[def.ear]
  const side = (fill: string) => (
    <>
      <path d={shapes.outer} fill={fill} />
      <path d={shapes.inner} fill={def.inner} opacity="0.85" />
      {def.ear === 'tufted' && (
        <path
          d="M11.4 8 C11.2 6.8 11.1 5.7 11.1 4.7 M13 7.8 C13.4 6.6 14 5.6 14.7 4.7"
          fill="none"
          stroke={fill}
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      )}
      {def.ear === 'folded' && (
        <path
          d="M14.2 21.8 C18.4 22.6 23.2 20.8 26.4 17.8"
          fill="none"
          stroke={def.dark}
          strokeWidth="1"
          strokeLinecap="round"
          opacity="0.35"
        />
      )}
    </>
  )
  return (
    <>
      <g className="cat-ear cat-ear--l">{side(leftFill)}</g>
      <g className="cat-ear cat-ear--r" transform="translate(64 0) scale(-1 1)">
        {side(rightFill)}
      </g>
    </>
  )
}

function CatFluff({ fill }: { fill: string }) {
  const d =
    'M14.6 25 C12 25.4 9.6 26.8 8 29.2 C10 29.4 11.6 30 13 31 C10.4 31.8 8.8 33.4 7.8 35.6 C10.4 35.4 12.4 36 14.4 37.4 C13.4 38.8 12.8 40.4 12.8 42.4 C15.2 41.6 17.6 41.8 20 43 Z'
  return (
    <g fill={fill}>
      <path d={d} />
      <path d={d} transform="translate(64 0) scale(-1 1)" />
    </g>
  )
}

function CatEyes({ def, left, right }: { def: AvatarDef; left: string; right: string }) {
  const eyes = [
    { x: 23.6, color: left },
    { x: 40.4, color: right }
  ]
  return (
    <>
      {eyes.map(({ x, color }) => (
        <g key={x} className="pet-eye cat-eye">
          <ellipse
            cx={x}
            cy="28.6"
            rx="5.1"
            ry="6"
            fill={color}
            stroke={def.dark}
            strokeOpacity="0.35"
            strokeWidth="0.8"
          />
          <ellipse cx={x} cy="29.3" rx="2.2" ry="4.2" fill="#1E181A" />
          <circle cx={x - 1.5} cy="26.2" r="1.5" fill="#fff" />
          <circle cx={x + 1.4} cy="31.2" r="0.75" fill="#fff" opacity="0.65" />
        </g>
      ))}
    </>
  )
}

function CatFace({
  def,
  gid,
  leftEar,
  rightEar,
  headMarks
}: {
  def: AvatarDef
  gid: string
  leftEar: string
  rightEar: string
  headMarks: ReactNode
}) {
  const eyes = Array.isArray(def.eye) ? def.eye : [def.eye, def.eye]
  return (
    <>
      {def.fluffy && <CatFluff fill={def.base} />}
      {def.ear !== 'folded' && <CatEars def={def} leftFill={leftEar} rightFill={rightEar} />}
      <path className="cat-head" d={HEAD_PATH} fill={`url(#${gid}-head)`} />
      {def.ear === 'folded' && <CatEars def={def} leftFill={leftEar} rightFill={rightEar} />}
      {headMarks}

      {/* 嘴套 */}
      <ellipse cx="26.4" cy="37.2" rx="6.4" ry="5" fill={def.muzzle} opacity="0.95" />
      <ellipse cx="37.6" cy="37.2" rx="6.4" ry="5" fill={def.muzzle} opacity="0.95" />

      {/* 腮红 */}
      <ellipse cx="17.6" cy="34.8" rx="3.4" ry="2" fill="#FF8E79" opacity="0.3" />
      <ellipse cx="46.4" cy="34.8" rx="3.4" ry="2" fill="#FF8E79" opacity="0.3" />

      <CatEyes def={def} left={eyes[0]} right={eyes[1]} />

      {/* 鼻子 */}
      <path
        d="M29.8 35.8 C30.7 34.8 33.3 34.8 34.2 35.8 C33.8 36.8 32.7 37.6 32 37.7 C31.3 37.6 30.2 36.8 29.8 35.8 Z"
        fill={def.nose}
      />
      {/* 嘴 */}
      <path
        d="M32 37.6 C31.4 39.6 29.4 40.4 27.9 39.4 M32 37.6 C32.6 39.6 34.6 40.4 36.1 39.4"
        stroke={def.line}
        strokeWidth="1.1"
        fill="none"
        strokeLinecap="round"
        opacity="0.8"
      />
      {/* 胡须 */}
      <g stroke={def.line} strokeWidth="0.9" strokeLinecap="round" fill="none" opacity="0.5">
        <path d="M17.6 35.4 C14.4 34.6 12 34.2 9.8 34.2" />
        <path d="M17.8 37.6 C14.8 37.6 12.4 37.9 10.4 38.5" />
        <path d="M46.4 35.4 C49.6 34.6 52 34.2 54.2 34.2" />
        <path d="M46.2 37.6 C49.2 37.6 51.6 37.9 53.6 38.5" />
      </g>
    </>
  )
}

/* ------------------------------ 花纹 ------------------------------ */

function TabbyHead({ color }: { color: string }) {
  return (
    <g stroke={color} strokeWidth="2.1" strokeLinecap="round" fill="none" opacity="0.85">
      <path d="M25.4 16.4 C26.3 18.6 26.8 20.4 26.9 22.2" />
      <path d="M32 14.6 C32 17 32 19.2 32 21.6" />
      <path d="M38.6 16.4 C37.7 18.6 37.2 20.4 37.1 22.2" />
      <path d="M14.2 32.4 C15.8 32.6 17.2 33.2 18.2 34" />
      <path d="M49.8 32.4 C48.2 32.6 46.8 33.2 45.8 34" />
      <path d="M14.8 36.4 C16.4 36.4 17.8 36.8 18.8 37.4" />
      <path d="M49.2 36.4 C47.6 36.4 46.2 36.8 45.2 37.4" />
    </g>
  )
}

function HeadMarks({ def }: { def: AvatarDef }) {
  switch (def.id) {
    case 'xiaoyi':
    case 'xiaohu':
    case 'xiaoxiao':
      return <TabbyHead color={def.dark} />
    case 'xiaotang':
      return (
        <>
          <g fill={def.dark}>
            <ellipse cx="20.8" cy="20.2" rx="2.2" ry="1.6" />
            <ellipse cx="43.2" cy="20.2" rx="2.2" ry="1.6" />
            <ellipse cx="28.2" cy="15.2" rx="1.9" ry="1.4" />
            <ellipse cx="35.8" cy="15.2" rx="1.9" ry="1.4" />
            <ellipse cx="16.4" cy="27.2" rx="1.9" ry="1.5" />
            <ellipse cx="47.6" cy="27.2" rx="1.9" ry="1.5" />
            <ellipse cx="16.8" cy="35.2" rx="1.7" ry="1.3" />
            <ellipse cx="47.2" cy="35.2" rx="1.7" ry="1.3" />
          </g>
          <g fill={def.light}>
            <ellipse cx="20.8" cy="20.2" rx="1" ry="0.7" />
            <ellipse cx="43.2" cy="20.2" rx="1" ry="0.7" />
          </g>
        </>
      )
    case 'xiaopiao':
      return (
        <>
          <path
            d="M13.6 27.6 C14.2 20.2 18.8 14.8 25 12.8 C26.6 17.4 24 22.8 19.2 26.4 C17 28 15 28.4 13.6 27.6 Z"
            fill={TORTIE_ORANGE}
            opacity="0.95"
          />
          <path
            d="M49.2 28 C50 20.8 45.8 15.4 39.8 13.2 C37.6 17.6 39.8 21.8 44.4 25.2 C46.4 26.8 47.8 27.8 49.2 28 Z"
            fill="#9A5828"
            opacity="0.9"
          />
          <ellipse cx="29" cy="14.8" rx="3" ry="2" fill={TORTIE_ORANGE} opacity="0.8" />
          <ellipse cx="44" cy="34" rx="3.2" ry="2.2" fill="#A55F2A" opacity="0.75" />
        </>
      )
    case 'xiaoqing':
      return (
        <>
          <path
            d="M13.2 30 C13 22.2 17 15.2 25 12.4 C27.8 16.8 25.8 22.6 20.6 27.2 C17.6 29.8 15.2 31 13.2 30 Z"
            fill={CALICO_ORANGE}
          />
          <path
            d="M50.8 30 C51 22.2 47 15.2 39 12.4 C36.2 16.8 38.2 22.6 43.4 27.2 C46.4 29.8 48.8 31 50.8 30 Z"
            fill={CALICO_DARK}
          />
          <ellipse cx="28.8" cy="14.4" rx="3" ry="2" fill={CALICO_ORANGE} opacity="0.9" />
        </>
      )
    case 'xiaosong':
      return (
        <>
          <path
            d="M13.6 27 C14.8 19.4 21.4 13 32 12.6 C42.6 13 49.2 19.4 50.4 27 C46 23.6 39.4 21.8 32 21.8 C24.6 21.8 18 23.6 13.6 27 Z"
            fill={RAGDOLL_POINT}
            opacity="0.32"
          />
          <ellipse cx="32" cy="34.8" rx="12.4" ry="8.4" fill={RAGDOLL_POINT} opacity="0.12" />
        </>
      )
    case 'xiaomi':
    case 'xiaoying2':
      return (
        <g stroke={def.dark} strokeWidth="1.7" strokeLinecap="round" fill="none" opacity="0.28">
          <path d="M27 17.2 C27.8 19.2 28.2 20.8 28.3 22.4" />
          <path d="M32 15.6 C32 17.8 32 19.8 32 21.8" />
          <path d="M37 17.2 C36.2 19.2 35.8 20.8 35.7 22.4" />
        </g>
      )
    case 'xiaoying':
      return <ellipse cx="32" cy="33.4" rx="14.2" ry="11.2" fill={SEAL_POINT} opacity="0.93" />
    case 'xiaoge':
      return (
        <path
          d="M32 12.2 C34.2 17.4 36.4 21.6 37.6 25.4 C36.2 28.8 27.8 28.8 26.4 25.4 C27.6 21.6 29.8 17.4 32 12.2 Z"
          fill={TUXEDO_WHITE}
        />
      )
    default:
      return null
  }
}

function BodyMarks({ def }: { def: AvatarDef }) {
  switch (def.id) {
    case 'xiaoyi':
    case 'xiaoxiao':
      return (
        <g stroke={def.dark} strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.85">
          <path d="M19.2 48.4 C21.4 49.6 23 51 24.2 52.6" />
          <path d="M18 52.2 C20.4 53.4 22 54.8 23.2 56.4" />
          <path d="M44.8 48.4 C42.6 49.6 41 51 39.8 52.6" />
          <path d="M46 52.2 C43.6 53.4 42 54.8 40.8 56.4" />
        </g>
      )
    case 'xiaohu':
      return (
        <>
          <g stroke={def.dark} strokeWidth="2.2" strokeLinecap="round" fill="none" opacity="0.85">
            <path d="M19.2 48.4 C21.4 49.6 23 51 24.2 52.6" />
            <path d="M18 52.2 C20.4 53.4 22 54.8 23.2 56.4" />
            <path d="M44.8 48.4 C42.6 49.6 41 51 39.8 52.6" />
            <path d="M46 52.2 C43.6 53.4 42 54.8 40.8 56.4" />
          </g>
          <path
            d="M23 43.6 C24.6 47.6 26.8 48 27.8 51 C29 48.2 30.6 47.8 32 50.8 C33.4 47.8 35 48.2 36.2 51 C37.2 48 39.4 47.6 41 43.6 Z"
            fill={def.muzzle}
            opacity="0.94"
          />
        </>
      )
    case 'xiaosong':
      return (
        <path
          d="M23 43.6 C24.6 47.8 26.8 48.2 27.8 51.2 C29 48.4 30.6 48 32 51 C33.4 48 35 48.4 36.2 51.2 C37.2 48.2 39.4 47.8 41 43.6 Z"
          fill="#FFFCF5"
        />
      )
    case 'xiaomi':
      return <ellipse cx="32" cy="51" rx="8.4" ry="8.2" fill={def.muzzle} opacity="0.55" />
    case 'xiaopiao':
      return (
        <>
          <path
            d="M16.8 52 C18.6 47 22.6 44 27.2 43.6 C25.8 48 24.6 51.4 23.6 57.8 C19.6 56.8 17.4 54.8 16.8 52 Z"
            fill={TORTIE_ORANGE}
            opacity="0.9"
          />
          <path
            d="M47.2 50.4 C45.2 46.6 41.4 43.8 37 43.8 C39.4 47 42.4 50.8 44.2 55.6 C45.8 54.2 46.8 52.4 47.2 50.4 Z"
            fill="#8F5326"
            opacity="0.85"
          />
        </>
      )
    case 'xiaoqing':
      return (
        <>
          <path
            d="M16.8 52 C18.4 47 22.4 44 27 43.6 C25.6 48 24.4 52 23.4 57.8 C19.6 56.8 17.4 54.8 16.8 52 Z"
            fill={CALICO_ORANGE}
          />
          <path
            d="M47.2 50.2 C45.2 46.4 41.4 43.8 37 43.8 C39.4 47 42.4 50.6 44.2 55.4 C45.8 54 46.8 52.2 47.2 50.2 Z"
            fill={CALICO_DARK}
          />
          <ellipse
            cx="27.4"
            cy="49.2"
            rx="3.4"
            ry="2.4"
            fill={CALICO_ORANGE}
            opacity="0.9"
            transform="rotate(-18 27.4 49.2)"
          />
        </>
      )
    case 'xiaoge':
      return (
        <path
          d="M32 43.6 C37.6 44.6 41.4 48.2 41.4 52.4 C41.4 55.2 39.6 57.4 37.2 58.8 L26.8 58.8 C24.4 57.4 22.6 55.2 22.6 52.4 C22.6 48.2 26.4 44.6 32 43.6 Z"
          fill={TUXEDO_WHITE}
        />
      )
    case 'xiaogui':
      return <ellipse cx="32" cy="51.4" rx="8.2" ry="7.8" fill="#FFF8EC" opacity="0.85" />
    case 'xiaoying2':
      return <ellipse cx="32" cy="51.4" rx="8.4" ry="8" fill={def.light} opacity="0.8" />
    case 'xiaotang':
      return (
        <g>
          <ellipse cx="21.6" cy="49" rx="2.6" ry="2" fill={def.dark} />
          <ellipse cx="21.6" cy="49" rx="1.1" ry="0.8" fill={def.light} />
          <ellipse cx="44.4" cy="49" rx="2.6" ry="2" fill={def.dark} />
          <ellipse cx="44.4" cy="49" rx="1.1" ry="0.8" fill={def.light} />
          <ellipse cx="26.4" cy="44.4" rx="2.2" ry="1.7" fill={def.dark} />
          <ellipse cx="37.6" cy="44.4" rx="2.2" ry="1.7" fill={def.dark} />
          <ellipse cx="20.2" cy="54.2" rx="2.2" ry="1.7" fill={def.dark} />
          <ellipse cx="43.8" cy="54.2" rx="2.2" ry="1.7" fill={def.dark} />
        </g>
      )
    default:
      return null
  }
}

function TailBands({ def, width }: { def: AvatarDef; width: number }) {
  const base = { d: TAIL_PATH, fill: 'none', strokeWidth: width } as const
  switch (def.id) {
    case 'xiaoyi':
    case 'xiaohu':
    case 'xiaoxiao':
    case 'xiaotang':
      return <path {...base} stroke={def.dark} strokeDasharray="1.7 5.4" opacity="0.85" />
    case 'xiaoqing':
      return (
        <>
          <path {...base} stroke={CALICO_ORANGE} strokeDasharray="2.4 8" />
          <path
            {...base}
            stroke={CALICO_DARK}
            strokeDasharray="2.4 8"
            strokeDashoffset="-5.2"
          />
        </>
      )
    case 'xiaopiao':
      return <path {...base} stroke={TORTIE_ORANGE} strokeDasharray="2.8 6.2" opacity="0.85" />
    case 'xiaomi':
    case 'xiaoying2':
      return <path {...base} stroke={def.dark} strokeDasharray="2 7" opacity="0.35" />
    case 'xiaoge':
      return (
        <path
          d="M54.2 41.8 C53.2 41.2 52.4 41.1 51.4 41.3"
          fill="none"
          stroke={TUXEDO_WHITE}
          strokeWidth={width}
          strokeLinecap="round"
        />
      )
    default:
      return null
  }
}

function CatArt({ def, gid }: { def: AvatarDef; gid: string }) {
  const earFill = def.earFill ?? def.base
  const leftEar =
    def.id === 'xiaoqing' ? CALICO_ORANGE : def.id === 'xiaopiao' ? TORTIE_ORANGE : earFill
  const rightEar = def.id === 'xiaoqing' ? CALICO_DARK : earFill
  const tailWidth = def.fluffy ? 8.2 : 6.4
  const pawFill = def.id === 'xiaoying' ? SEAL_POINT : def.muzzle
  return (
    <>
      <defs>
        <radialGradient id={`${gid}-head`} cx="36%" cy="24%" r="82%">
          <stop offset="0%" stopColor={def.light} />
          <stop offset="55%" stopColor={def.base} />
          <stop offset="100%" stopColor={def.dark} />
        </radialGradient>
        <radialGradient id={`${gid}-body`} cx="38%" cy="20%" r="85%">
          <stop offset="0%" stopColor={def.light} />
          <stop offset="60%" stopColor={def.base} />
          <stop offset="100%" stopColor={def.dark} />
        </radialGradient>
      </defs>

      <ellipse cx="32" cy="60.6" rx="20" ry="2.6" fill="#000" opacity="0.16" />

      {/* 尾巴 */}
      <g className="cat-tail">
        <path
          d={TAIL_PATH}
          fill="none"
          stroke={def.tail ?? `url(#${gid}-body)`}
          strokeWidth={tailWidth}
          strokeLinecap="round"
        />
        <TailBands def={def} width={tailWidth} />
      </g>

      {/* 身体 */}
      <path d={BODY_PATH} fill={`url(#${gid}-body)`} />
      <BodyMarks def={def} />
      <ellipse cx="32" cy="44.4" rx="11.5" ry="3.2" fill="#000" opacity="0.08" />

      {/* 爪子 */}
      <ellipse cx="25.2" cy="58.2" rx="4.5" ry="2.9" fill={pawFill} />
      <ellipse cx="38.8" cy="58.2" rx="4.5" ry="2.9" fill={pawFill} />
      <g stroke={def.line} strokeWidth="0.8" opacity="0.25" strokeLinecap="round" fill="none">
        <path d="M23.8 57.2 L23.8 59.6 M26.6 57.2 L26.6 59.6" />
        <path d="M37.4 57.2 L37.4 59.6 M40.2 57.2 L40.2 59.6" />
      </g>

      <CatFace
        def={def}
        gid={gid}
        leftEar={leftEar}
        rightEar={rightEar}
        headMarks={<HeadMarks def={def} />}
      />
    </>
  )
}

export function PetAvatar({
  avatar,
  size = 56,
  className,
  animate = true
}: {
  avatar: string
  size?: number | string
  className?: string
  animate?: boolean
}) {
  if (avatar === MAIN_AVATAR) {
    return <Mascot size={size} className={className} />
  }
  const def = avatarDef(avatar)
  return (
    <svg
      className={`pet-svg ${animate ? 'pet-svg--anim' : ''} ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={def.name}
    >
      <CatArt def={def} gid={`cat-${def.id}`} />
    </svg>
  )
}
