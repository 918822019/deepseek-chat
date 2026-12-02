export type ReportAction =
  | 'bank-answer'
  | 'study'
  | 'exercise'
  | 'dialogue'
  | 'attempt'
  | 'dialogue-reply'
  | 'hint'
  | 'explain'
  | 'review'
  | 'mock-exam'
  | 'mock-grade'
export type ReportTurn = { time: string; action: ReportAction; learner: string; tutor: string }
export type ReportEntry = {
  kind: 'practice' | 'paper'
  title: string
  question: string
  time: string
  turns: ReportTurn[]
  score: { earned: number; total: number } | null
}
export type DailyReport = { day: string; entries: ReportEntry[] }
export function validReport(value: unknown): value is DailyReport
export function renderReport(report: DailyReport, signedIn?: boolean): string
