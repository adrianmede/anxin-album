export type Role = 'admin' | 'child' | 'elder'
export type Member = {
  id: string
  name: string
  role: Role
  phone: string
  desktop: boolean
  active: boolean
  subscriptions: number
  lastSeen: number
}
export type Reminder = {
  id: string
  elderId: string
  title: string
  time: string
  repeat: 'daily' | 'weekly' | 'once'
  weekdays: number[]
  date: string
  note: string
  ownerId: string
  by: string
}
export type Today = Reminder & {
  day: string
  dueAt: number
  status: 'pending' | 'done' | 'overdue'
  overdueMinutes: number
  callResult: '' | 'done' | 'later' | 'missed'
  callBy: string
}
export type Family = {
  mediaUnavailable?: boolean
  me: Member | null
  members: Member[]
  reminders: Reminder[]
  today: Today[]
  photos: {
    id: string
    elderId: string
    by: string
    caption: string
    url: string
    audioUrl: string
    createdAt: number
  }[]
  messages: {
    id: string
    elderId: string
    toId: string
    toName: string
    url: string
    heard: boolean
    createdAt: number
  }[]
  logs: { by: string; text: string; createdAt: number; elderId: string }[]
  uploadPrefix: string
  templateId: string
  paywall: boolean
  premium: boolean
  paidUntil: number
  priceYear: number
  voiceRemaining: number | null
  day: string
  serverTime: number
  overdueMinutes: number
  sandbox: boolean
  freeVoiceDaily: number
}
export type Hub = Family & { me: Member }
export type Payload = Record<string, unknown>
export type Run = (task: () => Promise<unknown>, note?: string) => Promise<boolean>
export type Props = { data: Hub; run: Run; busy: boolean; focusId: string; focusDay: string }
export const dateTime = (ms: number) =>
  ms ? new Date(ms + 28800000).toISOString().slice(0, 16).replace('T', ' ') : '还没有记录'
export const callLabel = { done: '已提醒并完成', later: '稍后再提醒', missed: '没接通', '': '' }
export const days = ['一', '二', '三', '四', '五', '六', '日']
export const rule = (r: Reminder) =>
  r.repeat === 'daily'
    ? '每天'
    : r.repeat === 'once'
    ? r.date
    : '每周' + r.weekdays.map((i) => days[i - 1]).join('、')
export const newId = () => Date.now() + '-' + Math.random().toString(36).slice(2, 12)
export function inviteCode(raw: string) {
  const candidate = raw
    .replace(/^ANXIN:/i, '')
    .replace(/[\s-]/g, '')
    .toUpperCase()
  return /^[0-9A-F]{16}$/.test(candidate) ? candidate : ''
}
export function dueNow(items: Today[], time: number, seen: Set<string>) {
  return items.filter(
    (r) =>
      r.status !== 'done' && r.dueAt <= time && time - r.dueAt < 90000 && !seen.has(r.id + ':' + r.dueAt)
  )
}
