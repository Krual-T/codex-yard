import { CalendarDays, ExternalLink, List, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FeishuEvent } from '../../lib/feishu.ts';
import { FeishuRequestError, readFeishu, useFeishu } from './feishu-connection.tsx';
import type { mountFeishuWeek } from './feishu-week-runtime.ts';
import { PageError, usePageData } from './page-controls.tsx';

declare const __yardFeishuWeekUrl: string;

const dateRange = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dayNumber = new Intl.DateTimeFormat(undefined, { day: 'numeric' });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const noEvents: FeishuEvent[] = [];

function offsetDay(date: number, offset: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + offset);
  next.setHours(0, 0, 0, 0);
  return +next;
}

function dateKey(time: number) {
  const date = new Date(time);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function WeekGrid({ week, events, fail }: { week: string; events: FeishuEvent[]; fail(): void }) {
  const frame = useRef<HTMLDivElement>(null);
  const instance = useRef<ReturnType<typeof mountFeishuWeek> | undefined>(undefined);
  const latestEvents = useRef(events);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    latestEvents.current = events;
    instance.current?.setEvents(events);
  }, [events]);
  useEffect(() => {
    let current = true;
    void (import(__yardFeishuWeekUrl) as Promise<{ mountFeishuWeek: typeof mountFeishuWeek }>).then(runtime => {
      if (!current || !frame.current) return;
      instance.current = runtime.mountFeishuWeek(frame.current, week);
      instance.current.setEvents(latestEvents.current);
      setReady(true);
    }).catch(() => { if (current) fail(); });
    return () => { current = false; instance.current?.destroy(); instance.current = undefined; };
  }, [week, fail]);
  return <div className="yard-feishu-week" role="region" aria-label="Calendar week">
    {!ready && <p role="status" className="yard-page-muted">Loading week view...</p>}
    <div ref={frame} className="yard-feishu-week-grid" />
  </div>;
}

function DayAgenda({ day, events, today }: { day: number; events: FeishuEvent[]; today: number }) {
  const nextDay = offsetDay(day, 1);
  const date = dateKey(day);
  const visible = events.filter(event => typeof event.start === 'string'
    ? event.start === date || (event.start < date && typeof event.end === 'string' && date < event.end)
    : event.start < nextDay && (event.start >= day || (typeof event.end === 'number' && event.end > day)));
  const next = day === today ? visible.find(event => typeof event.start === 'number' && event.start >= Date.now()) : undefined;
  return <section className="yard-feishu-day" aria-label="Day agenda">
    <h3>{dayLabel.format(day)}</h3>
    {!visible.length ? <p className="yard-page-muted">No events {day === today ? 'today' : 'on this day'}.</p>
      : <ul>{visible.map(event => <li key={event.id + ':' + event.start} className="yard-feishu-event" data-next={event === next || undefined}>
        <div className="yard-feishu-time">{typeof event.start === 'number' ? <>
          {event.start < day ? <span>Ongoing</span> : <time dateTime={new Date(event.start).toISOString()}>{clock.format(event.start)}</time>}
          {typeof event.end === 'number' && (event.end > nextDay ? <small>Continues</small>
            : <small><time dateTime={new Date(event.end).toISOString()}>{clock.format(event.end)}</time></small>)}
        </> : 'All day'}</div>
        <div className="yard-feishu-summary"><strong>{event.title}</strong>{event === next && <small>Up next</small>}</div>
        {event.url && <a href={event.url} target="_blank" rel="noreferrer" aria-label={'Open in Feishu: ' + event.title} title="Open in Feishu">
          <ExternalLink size={15} aria-hidden="true" />
        </a>}
      </li>)}</ul>}
  </section>;
}

export function FeishuCalendar() {
  const [view, setView] = useState<'week' | 'agenda'>('week');
  const [wide, setWide] = useState(false);
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const panel = useRef<HTMLElement>(null);
  const [now, setNow] = useState(Date.now);
  const [selected, setSelected] = useState<number>();
  const { reload } = useFeishu();
  useLayoutEffect(() => {
    const element = panel.current!;
    const measure = () => setWide(element.clientWidth >= 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = +midnight;
  const start = offsetDay(today, -((midnight.getDay() + 6) % 7));
  const end = offsetDay(start, 7);
  const day = selected !== undefined && selected >= start && selected < end ? selected : today;
  const read = useCallback(async (fresh: boolean) => {
    const query = new URLSearchParams({ start: String(start / 1000), end: String(end / 1000) });
    if (fresh) query.set('fresh', '1');
    try { return (await readFeishu<{ events: FeishuEvent[] }>('agenda?' + query)).events; }
    catch (error) {
      if (error instanceof FeishuRequestError && (error.kind === 'not-connected' || error.kind === 'reconnect')) void reload();
      throw error;
    }
  }, [start, end, reload]);
  const { value, error, refresh } = usePageData(read, { freshOnRefresh: true });
  const events = useMemo(() => value?.slice().sort((a, b) => typeof a.start === 'string'
    ? typeof b.start === 'string' ? a.start.localeCompare(b.start) : -1
    : typeof b.start === 'number' ? a.start - b.start : 1) ?? noEvents, [value]);
  const showWeek = wide && !failed && view === 'week';

  return <section ref={panel} className="yard-integration-content yard-feishu-calendar">
    <div className="yard-integration-toolbar yard-feishu-calendar-toolbar">
      <div>
        <small className="yard-feishu-week-label">This week</small>
        <h2>{dateRange.formatRange(start, offsetDay(start, 6))}</h2>
      </div>
      <div className="yard-feishu-calendar-tools">
        {wide && !failed && <div className="yard-page-segments" role="group" aria-label="Calendar view">
          <button type="button" aria-pressed={showWeek} onClick={() => setView('week')}><CalendarDays size={14} aria-hidden="true" />Week</button>
          <button type="button" aria-pressed={!showWeek} onClick={() => setView('agenda')}><List size={14} aria-hidden="true" />Agenda</button>
        </div>}
        <button type="button" className="yard-integration-refresh" onClick={refresh} aria-label="Refresh calendar" title="Refresh calendar">
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
    <PageError error={error} retry={refresh} />
    {failed && <p role="status" className="yard-page-muted">Week view unavailable. Showing the agenda.</p>}
    {showWeek ? <div className="yard-feishu-calendar-body" aria-busy={!value && !error}>
      {!value && !error && <p className="yard-feishu-calendar-status yard-page-muted" role="status">Loading events...</p>}
      <WeekGrid key={start} week={dateKey(start)} events={events} fail={fail} />
    </div> : <>
      <div className="yard-feishu-day-strip" role="group" aria-label="Choose a day">
        {Array.from({ length: 7 }, (_, index) => {
          const date = offsetDay(start, index);
          return <button key={date} type="button" aria-label={dayLabel.format(date)} aria-pressed={date === day}
            aria-current={date === today ? 'date' : undefined} onClick={() => setSelected(date)}>
            <span>{weekday.format(date)}</span><strong>{dayNumber.format(date)}</strong>
          </button>;
        })}
      </div>
      {value ? <DayAgenda day={day} events={events} today={today} /> : !error && <p role="status" className="yard-page-muted">Loading events...</p>}
    </>}
  </section>;
}
