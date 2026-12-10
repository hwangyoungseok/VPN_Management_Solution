import { useState } from 'react'
import { AlertTriangle, CalendarClock, Clock, Loader2, Play, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'

import { PageHeader } from '@/components/layout/page-header'
import { BatchRunBadge, QueueJobBadge } from '@/components/status-badge'
import { TablePagination } from '@/components/table-pagination'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  batchBusinessToday,
  batchCatchUpDays,
  dailyBatchJobs,
  queueJobStates,
  queueJobs as initialQueueJobs,
  shiftDate,
  type BatchRunRecord,
  type DailyBatchJob,
  type QueueJob,
  type QueueJobState,
} from '@/data/mock'
import { useMockStore } from '@/data/use-mock-store'
import { cn } from '@/lib/utils'

// 목업 시계. 제품은 서버 시각(업무 시간대)을 쓴다.
const mockNow = '2026-10-05 10:42:13'

type DayState = BatchRunRecord['status'] | '미실행' | '없음'

// DailyBatchRunner.GetPendingDatesAsync와 같은 규칙: 마지막 성공 다음 날부터 전일까지, 최대 31일.
function pendingDates(job: DailyBatchJob): string[] {
  const yesterday = shiftDate(batchBusinessToday, -1)
  const windowStart = shiftDate(yesterday, -(batchCatchUpDays - 1))
  const lastSucceeded = job.runs
    .filter((r) => r.status === '성공' && r.businessDate <= yesterday)
    .map((r) => r.businessDate)
    .sort()
    .at(-1)

  let start = lastSucceeded ? shiftDate(lastSucceeded, 1) : yesterday
  if (start < windowStart) start = windowStart

  const dates: string[] = []
  for (let date = start; date <= yesterday; date = shiftDate(date, 1)) dates.push(date)
  return dates
}

function dayStates(job: DailyBatchJob): { date: string; state: DayState; run?: BatchRunRecord }[] {
  const yesterday = shiftDate(batchBusinessToday, -1)
  const pending = new Set(pendingDates(job))
  return Array.from({ length: batchCatchUpDays }, (_, i) => {
    const date = shiftDate(yesterday, i - (batchCatchUpDays - 1))
    const run = job.runs.find((r) => r.businessDate === date)
    const state: DayState = run ? run.status : pending.has(date) ? '미실행' : '없음'
    return { date, state, run }
  })
}

function formatDuration(sec: number): string {
  return sec < 60 ? `${sec}초` : `${Math.floor(sec / 60)}분 ${sec % 60}초`
}

function formatRange(dates: string[]): string {
  if (dates.length === 0) return '없음'
  if (dates.length === 1) return dates[0]
  return `${dates[0]} ~ ${dates[dates.length - 1]} (${dates.length}일)`
}

// 백그라운드 작업 관리. Hangfire 기본 대시보드 대신 제품 화면에서 배치와 작업 큐를 다룬다.
// 관리자가 직접 한 실행 · 재시도 · 삭제는 감사 로그(§11)에 남긴다.
export function BackgroundJobsPage() {
  const { logAudit } = useMockStore()
  const [jobs, setJobs] = useState(dailyBatchJobs)
  const [queue, setQueue] = useState(initialQueueJobs)
  const [tab, setTab] = useState('batches')
  const [filter, setFilter] = useState<QueueJobState>('실패')
  const [triggerTarget, setTriggerTarget] = useState<DailyBatchJob | null>(null)
  const [detail, setDetail] = useState<QueueJob | null>(null)

  const pendingTotal = jobs.reduce((sum, job) => sum + pendingDates(job).length, 0)
  const count = (state: QueueJobState) => queue.filter((j) => j.state === state).length

  const openQueue = (state: QueueJobState) => {
    setFilter(state)
    setTab('queue')
  }

  // 목업: 처리 대상 날짜를 실행중으로 바꾼 뒤 잠시 후 성공으로 바꾼다.
  const runNow = (job: DailyBatchJob) => {
    const dates = pendingDates(job)
    const update = (status: BatchRunRecord['status']) =>
      setJobs((prev) => prev.map((j) => {
        if (j.name !== job.name) return j
        const others = j.runs.filter((r) => !dates.includes(r.businessDate))
        const touched = dates.map((date): BatchRunRecord => {
          const before = j.runs.find((r) => r.businessDate === date)
          return {
            businessDate: date,
            status,
            attemptCount: (before?.attemptCount ?? 0) + (status === '실행중' ? 1 : 0),
            startedAt: mockNow,
            durationSec: status === '실행중' ? 0 : 38,
          }
        })
        return { ...j, runs: [...others, ...touched].sort((a, b) => a.businessDate.localeCompare(b.businessDate)) }
      }))

    update('실행중')
    window.setTimeout(() => update('성공'), 2000)
    setTriggerTarget(null)
    logAudit({ action: '배치 즉시 실행', target: job.name, detail: `${job.title} / 업무일 ${formatRange(dates)}` })
  }

  const changeState = (job: QueueJob, state: QueueJobState, reason: string) =>
    setQueue((prev) => prev.map((j) => j.id === job.id
      ? { ...j, state, stateAt: mockNow, history: [{ state, at: mockNow, reason }, ...j.history] }
      : j))

  const retry = (job: QueueJob) => {
    changeState(job, '대기', '관리자 재시도 (홍길동)')
    logAudit({ action: '작업 재시도', target: `#${job.id}`, detail: `${job.title} / ${job.target} / 실패 → 대기` })
  }

  const runScheduled = (job: QueueJob) => {
    changeState(job, '대기', '관리자 즉시 실행 (홍길동)')
    logAudit({ action: '작업 즉시 실행', target: `#${job.id}`, detail: `${job.title} / ${job.target} / 예약 → 대기` })
  }

  const remove = (job: QueueJob) => {
    if (window.confirm(`작업 #${job.id} (${job.title})을 삭제하시겠습니까? 삭제한 작업은 실행되지 않으며 감사 로그에 기록됩니다.`)) {
      setQueue((prev) => prev.filter((j) => j.id !== job.id))
      logAudit({ action: '작업 삭제', target: `#${job.id}`, detail: `${job.title} / ${job.target} / ${job.state} 상태에서 삭제` })
    }
  }

  const stats = [
    { label: '밀린 업무일', value: pendingTotal, unit: '일', icon: CalendarClock, hint: '다음 실행에서 따라잡을 배치 날짜', tone: pendingTotal > 0, onClick: () => setTab('batches') },
    { label: '실패한 작업', value: count('실패'), unit: '건', icon: AlertTriangle, hint: '재시도를 모두 사용한 작업', tone: count('실패') > 0, onClick: () => openQueue('실패') },
    { label: '처리 중', value: count('처리중'), unit: '건', icon: Loader2, hint: '지금 서버에서 실행 중', tone: false, onClick: () => openQueue('처리중') },
    { label: '대기 · 예약', value: count('대기') + count('예약'), unit: '건', icon: Clock, hint: '실행 순서를 기다리거나 재시도 예정', tone: false, onClick: () => openQueue(count('예약') > 0 ? '예약' : '대기') },
  ]

  return (
    <>
      <PageHeader
        title="백그라운드 작업"
        requirement="§1.2"
        description="일일 배치의 업무일별 실행 결과와 메일 발송 같은 작업 큐를 확인하고 다시 실행합니다."
        actions={
          <>
            <span className="text-muted-foreground text-xs tabular-nums">갱신 {mockNow}</span>
            <Button variant="outline" size="sm">
              <RefreshCw className="size-4" />
              새로고침
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((s) => (
          <button key={s.label} type="button" onClick={s.onClick} className="rounded-xl text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Card className="hover:bg-muted/40 h-full transition-colors">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardDescription>{s.label}</CardDescription>
                  <s.icon className={cn('size-4', s.tone ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground')} />
                </div>
                <CardTitle className={cn('text-2xl tabular-nums', s.tone && 'text-rose-600 dark:text-rose-400')}>
                  {s.value}
                  <span className="text-muted-foreground ml-1 text-sm font-normal">{s.unit}</span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground text-xs">{s.hint}</p>
              </CardContent>
            </Card>
          </button>
        ))}
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="mt-6">
        <TabsList>
          <TabsTrigger value="batches">일일 배치</TabsTrigger>
          <TabsTrigger value="queue">
            작업 큐
            {count('실패') > 0 ? (
              <Badge variant="destructive" className="ml-1 h-4 px-1.5 text-[10px] tabular-nums">{count('실패')}</Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="batches" className="space-y-4 pt-4">
          {jobs.map((job) => (
            <BatchJobCard key={job.name} job={job} onRun={() => setTriggerTarget(job)} />
          ))}
        </TabsContent>

        <TabsContent value="queue" className="pt-4">
          <QueuePanel
            queue={queue}
            filter={filter}
            onFilter={setFilter}
            onDetail={setDetail}
            onRetry={retry}
            onRunScheduled={runScheduled}
            onDelete={remove}
          />
        </TabsContent>
      </Tabs>

      <TriggerDialog job={triggerTarget} onOpenChange={(open) => !open && setTriggerTarget(null)} onConfirm={runNow} />
      <QueueJobDialog job={detail} onOpenChange={(open) => !open && setDetail(null)} />
    </>
  )
}

const dayTone: Record<DayState, string> = {
  성공: 'bg-emerald-500/70',
  실패: 'bg-rose-500',
  실행중: 'bg-sky-500 animate-pulse motion-reduce:animate-none',
  미실행: 'bg-amber-400',
  없음: 'bg-muted',
}

function BatchJobCard({ job, onRun }: { job: DailyBatchJob; onRun: () => void }) {
  const [showHistory, setShowHistory] = useState(false)
  const pending = pendingDates(job)
  const days = dayStates(job)
  const last = [...job.runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)
  const failed = job.runs.find((r) => r.status === '실패')
  const running = job.runs.some((r) => r.status === '실행중')

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">{job.title}</CardTitle>
          <span className="text-muted-foreground bg-muted rounded px-1.5 py-0.5 text-[11px]">요구사항 {job.requirement}</span>
          {running ? (
            <BatchRunBadge status="실행중" />
          ) : failed ? (
            <Badge variant="outline" className="border-rose-500/20 bg-rose-500/10 font-normal text-rose-700 dark:text-rose-300">
              {failed.businessDate} 실패 · 이후 {pending.length - 1}일 대기
            </Badge>
          ) : pending.length > 0 ? (
            <Badge variant="outline" className="border-amber-500/20 bg-amber-500/10 font-normal text-amber-700 dark:text-amber-300">
              처리 대기 {pending.length}일
            </Badge>
          ) : (
            <Badge variant="outline" className="border-emerald-500/20 bg-emerald-500/10 font-normal text-emerald-700 dark:text-emerald-300">
              정상
            </Badge>
          )}
        </div>
        <CardDescription>{job.description}</CardDescription>
        <CardAction>
          <Button size="sm" variant={pending.length > 0 ? 'default' : 'outline'} disabled={running} onClick={onRun}>
            <Play className="size-4" />
            지금 실행
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
          <div>
            <dt className="text-muted-foreground text-xs">일정</dt>
            <dd className="mt-1">
              {job.schedule} <span className="text-muted-foreground font-mono text-xs">({job.cron})</span>
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">마지막 실행</dt>
            <dd className="mt-1 flex items-center gap-2 tabular-nums">
              {last ? (
                <>
                  {last.startedAt.slice(5, 16)}
                  <BatchRunBadge status={last.status} />
                </>
              ) : '없음'}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">다음 실행</dt>
            <dd className="mt-1 tabular-nums">{job.nextRun.slice(0, 16)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">처리할 업무일</dt>
            <dd className={cn('mt-1 tabular-nums', pending.length > 0 && !running && 'text-amber-700 dark:text-amber-300')}>
              {running ? '처리 중' : formatRange(pending)}
            </dd>
          </div>
        </dl>

        {failed && !running ? (
          <p role="alert" className="rounded-md border border-rose-500/20 bg-rose-500/5 p-3 text-xs leading-relaxed text-rose-700 dark:text-rose-300">
            <span className="font-medium">{failed.businessDate} 처리 실패 ({failed.attemptCount}회 시도)</span> — {failed.error}
            <br />
            <span className="text-muted-foreground">실패한 날짜가 성공할 때까지 이후 날짜는 처리하지 않습니다. 원인을 해결한 뒤 지금 실행하세요.</span>
          </p>
        ) : null}

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground text-xs">최근 {batchCatchUpDays}일 업무일 상태</span>
            <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-[11px]">
              {(['성공', '실패', '미실행', '실행중', '없음'] as DayState[]).map((s) => (
                <span key={s} className="flex items-center gap-1">
                  <span className={cn('size-2.5 rounded-sm', dayTone[s])} />
                  {s === '없음' ? '대상 아님' : s}
                </span>
              ))}
            </div>
          </div>
          <ol className="grid grid-cols-[repeat(31,minmax(0,1fr))] gap-0.5 sm:gap-1">
            {days.map((d) => {
              const label = `${d.date} · ${d.state === '없음' ? '대상 아님 (첫 실행 이전)' : d.state}${d.run ? ` · 시도 ${d.run.attemptCount}회` : ''}`
              return (
                <li key={d.date} title={label} aria-label={label} className={cn('h-6 rounded-sm sm:h-7', dayTone[d.state])} />
              )
            })}
          </ol>
          <div className="text-muted-foreground mt-1 flex justify-between text-[10px] tabular-nums">
            <span>{days[0].date.slice(5)}</span>
            <span>{days[days.length - 1].date.slice(5)}</span>
          </div>
        </div>

        <div>
          <Button variant="ghost" size="sm" className="-ml-2.5" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? '실행 이력 접기' : '실행 이력 보기'}
          </Button>
          {showHistory ? (
            <div className="mt-2 overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>업무일</TableHead>
                    <TableHead>상태</TableHead>
                    <TableHead className="text-right">시도</TableHead>
                    <TableHead>시작</TableHead>
                    <TableHead className="text-right">소요</TableHead>
                    <TableHead>오류</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...job.runs].reverse().slice(0, 10).map((r) => (
                    <TableRow key={r.businessDate}>
                      <TableCell className="tabular-nums">{r.businessDate}</TableCell>
                      <TableCell><BatchRunBadge status={r.status} /></TableCell>
                      <TableCell className="text-right tabular-nums">{r.attemptCount}</TableCell>
                      <TableCell className="tabular-nums">
                        {r.startedAt}
                        {r.startedAt.slice(0, 10) !== shiftDate(r.businessDate, 1) ? (
                          <Badge variant="secondary" className="ml-2 font-normal">따라잡기</Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{r.status === '실행중' ? '—' : formatDuration(r.durationSec)}</TableCell>
                      <TableCell className="text-muted-foreground max-w-[320px] truncate text-xs" title={r.error}>{r.error ?? ''}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}

function QueuePanel({
  queue,
  filter,
  onFilter,
  onDetail,
  onRetry,
  onRunScheduled,
  onDelete,
}: {
  queue: QueueJob[]
  filter: QueueJobState
  onFilter: (state: QueueJobState) => void
  onDetail: (job: QueueJob) => void
  onRetry: (job: QueueJob) => void
  onRunScheduled: (job: QueueJob) => void
  onDelete: (job: QueueJob) => void
}) {
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const rows = queue.filter((j) => j.state === filter)
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const current = Math.min(page, pages)

  return (
    <Card>
      <CardHeader className="gap-4">
        <div role="group" aria-label="작업 상태" className="flex flex-wrap gap-2">
          {queueJobStates.map((state) => {
            const n = queue.filter((j) => j.state === state).length
            return (
              <Button
                key={state}
                size="sm"
                variant={filter === state ? 'secondary' : 'ghost'}
                aria-pressed={filter === state}
                onClick={() => {
                  onFilter(state)
                  setPage(1)
                }}
              >
                {state}
                <span className={cn('tabular-nums', state === '실패' && n > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground')}>{n}</span>
              </Button>
            )
          })}
        </div>
        <CardDescription>
          {filter === '성공' && '성공한 작업은 24시간 동안만 보관하고 자동으로 정리됩니다.'}
          {filter === '실패' && '재시도 10회를 모두 사용한 작업입니다. 원인을 확인한 뒤 재시도하거나 삭제하세요.'}
          {filter === '예약' && '실패 후 재시도를 기다리는 작업입니다. 예정 시각 전에 바로 실행할 수 있습니다.'}
          {filter === '처리중' && '실행 중인 작업은 중지할 수 없습니다. 끝날 때까지 기다리세요.'}
          {filter === '대기' && '실행 순서를 기다리는 작업입니다.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>작업</TableHead>
                <TableHead>대상</TableHead>
                <TableHead>상태</TableHead>
                <TableHead className="text-right">시도</TableHead>
                <TableHead>생성</TableHead>
                <TableHead>상태 변경</TableHead>
                <TableHead className="text-right">관리</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-muted-foreground py-10 text-center">
                    {filter} 상태인 작업이 없습니다.
                  </TableCell>
                </TableRow>
              ) : rows.slice((current - 1) * size, current * size).map((job) => (
                <TableRow key={job.id}>
                  <TableCell className="font-mono text-xs">#{job.id}</TableCell>
                  <TableCell>
                    <button type="button" className="text-left hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onDetail(job)}>
                      {job.title}
                    </button>
                    {job.error ? (
                      <div className="text-muted-foreground max-w-[280px] truncate text-xs" title={job.error}>{job.error.split('\n')[0]}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{job.target}</TableCell>
                  <TableCell><QueueJobBadge state={job.state} /></TableCell>
                  <TableCell className="text-right tabular-nums">{job.attempts}</TableCell>
                  <TableCell className="tabular-nums">{job.createdAt.slice(5)}</TableCell>
                  <TableCell className="tabular-nums">{job.stateAt.slice(5)}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {job.state === '실패' ? (
                        <Button variant="outline" size="xs" onClick={() => onRetry(job)}>
                          <RotateCcw />
                          재시도
                        </Button>
                      ) : null}
                      {job.state === '예약' ? (
                        <Button variant="outline" size="xs" onClick={() => onRunScheduled(job)}>
                          <Play />
                          지금 실행
                        </Button>
                      ) : null}
                      {job.state === '실패' || job.state === '예약' || job.state === '대기' ? (
                        <Button variant="ghost" size="icon-xs" aria-label={`작업 #${job.id} 삭제`} onClick={() => onDelete(job)}>
                          <Trash2 />
                        </Button>
                      ) : null}
                      <Button variant="ghost" size="xs" onClick={() => onDetail(job)}>상세</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <TablePagination
          page={current}
          pages={pages}
          size={size}
          total={rows.length}
          onPage={setPage}
          onSize={(n) => {
            setSize(n)
            setPage(1)
          }}
        />
      </CardContent>
    </Card>
  )
}

function TriggerDialog({
  job,
  onOpenChange,
  onConfirm,
}: {
  job: DailyBatchJob | null
  onOpenChange: (open: boolean) => void
  onConfirm: (job: DailyBatchJob) => void
}) {
  const pending = job ? pendingDates(job) : []
  return (
    <Dialog open={job !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {job ? (
          <>
            <DialogHeader>
              <DialogTitle>{job.title} 지금 실행</DialogTitle>
              <DialogDescription>예약 시각을 기다리지 않고 바로 실행합니다.</DialogDescription>
            </DialogHeader>
            <div className="bg-muted/50 space-y-2 rounded-md p-3 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">처리할 업무일</span>
                <span className="text-right tabular-nums">{formatRange(pending)}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">다음 예약 실행</span>
                <span className="tabular-nums">{job.nextRun.slice(0, 16)} (변경 없음)</span>
              </div>
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {pending.length > 0
                ? '오래된 날짜부터 하루씩 처리합니다. 중간에 실패하면 그 날짜에서 멈추고 이후 날짜는 다음 실행으로 넘깁니다.'
                : '모든 업무일을 처리했습니다. 이미 성공한 날짜는 다시 처리하지 않으므로 실행할 내용이 없습니다.'}
              {pending.length > 0 ? ' 실행한 관리자와 처리 범위는 감사 로그에 남습니다.' : null}
            </p>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>취소</DialogClose>
              <Button disabled={pending.length === 0} onClick={() => onConfirm(job)}>
                <Play className="size-4" />
                실행
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function QueueJobDialog({ job, onOpenChange }: { job: QueueJob | null; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={job !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
        {job ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <span className="text-muted-foreground font-mono text-sm">#{job.id}</span>
                {job.title}
                <QueueJobBadge state={job.state} />
              </DialogTitle>
              <DialogDescription className="font-mono text-xs break-all">{job.type}</DialogDescription>
            </DialogHeader>

            <section aria-label="인자">
              <h3 className="mb-2 text-sm font-medium">인자</h3>
              <dl className="bg-muted/50 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md p-3 font-mono text-xs">
                {Object.entries(job.args).map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="break-all">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>

            {job.error ? (
              <section aria-label="마지막 오류">
                <h3 className="mb-2 text-sm font-medium">마지막 오류</h3>
                <pre className="overflow-x-auto rounded-md border border-rose-500/20 bg-rose-500/5 p-3 text-xs leading-relaxed whitespace-pre-wrap text-rose-700 dark:text-rose-300">
                  {job.error}
                </pre>
              </section>
            ) : null}

            <section aria-label="상태 이력">
              <h3 className="mb-2 text-sm font-medium">상태 이력</h3>
              <ol className="space-y-3 border-l pl-4">
                {job.history.map((h, i) => (
                  <li key={`${h.at}-${i}`} className="relative">
                    <span className={cn('absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-background', i === 0 ? 'bg-primary' : 'bg-muted-foreground/40')} />
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {h.state === '삭제' ? <Badge variant="secondary">삭제</Badge> : <QueueJobBadge state={h.state} />}
                      <span className="text-muted-foreground text-xs tabular-nums">{h.at}</span>
                    </div>
                    {h.reason ? <p className="text-muted-foreground mt-0.5 text-xs">{h.reason}</p> : null}
                  </li>
                ))}
              </ol>
            </section>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
