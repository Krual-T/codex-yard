import { Calendar, type EventSourceApi } from '@fullcalendar/core';
import timeGrid from '@fullcalendar/timegrid';
import type { FeishuEvent } from '../../lib/feishu.ts';

/*!
 * FullCalendar core, daygrid and timegrid. Copyright (c) 2021 Adam Shaw.
 * Preact. Copyright (c) 2015-present Jason Miller.
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
 * WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dayNumber = new Intl.DateTimeFormat(undefined, { day: 'numeric' });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function mountFeishuWeek(element: HTMLElement, date: string) {
  const calendar = new Calendar(element, {
    plugins: [timeGrid],
    initialView: 'timeGridWeek',
    initialDate: date,
    firstDay: 1,
    headerToolbar: false,
    height: '100%',
    dayMaxEventRows: 3,
    allDayText: 'All day',
    scrollTime: '08:00:00',
    scrollTimeReset: false,
    slotEventOverlap: false,
    displayEventEnd: false,
    eventMinHeight: 26,
    eventShortHeight: 38,
    nowIndicator: true,
    slotLabelFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
    eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
    dayHeaderContent({ date }) {
      const day = document.createElement('span');
      day.className = 'yard-feishu-weekday';
      day.textContent = weekday.format(date);
      const number = document.createElement('strong');
      number.className = 'yard-feishu-day-number';
      number.textContent = dayNumber.formatToParts(date).find(part => part.type === 'day')?.value ?? String(date.getDate());
      return { domNodes: [day, number] };
    },
    eventDidMount({ event, el }) {
      el.title = !event.allDay && event.start && event.end
        ? event.title + ' (' + clock.formatRange(event.start, event.end) + ')' : event.title;
      if (el instanceof HTMLAnchorElement && event.url) {
        el.target = '_blank';
        el.rel = 'noreferrer';
        el.setAttribute('aria-label', 'Open in Feishu: ' + event.title);
      }
    },
  });
  calendar.render();
  let source: EventSourceApi | undefined;
  return {
    setEvents(events: readonly FeishuEvent[]) {
      calendar.batchRendering(() => {
        source?.remove();
        source = calendar.addEventSource(events.map(event => ({
          id: event.id + ':' + event.start,
          title: event.title,
          allDay: typeof event.start === 'string',
          start: event.start,
          end: typeof event.start === typeof event.end && event.end > event.start ? event.end : undefined,
          url: event.url,
        })));
      });
    },
    destroy: () => calendar.destroy(),
  };
}
