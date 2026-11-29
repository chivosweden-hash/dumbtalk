import { useEffect, useState } from 'preact/hooks';
import { FocusButton } from '../../components/FocusButton';
import { api } from '../../api/client';
import { useFocusManager } from '../../platform/Focus';
import { useSoftkeys } from '../../platform/Softkeys';
import styles from './CalendarScreen.module.scss';

type CalendarEvent = {
  id: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  calendar: string;
  location?: string;
  description?: string;
};

type CalendarData = { events: CalendarEvent[]; calendars: string[]; updatedAt: number };

function formatDate(event: CalendarEvent) {
  const start = new Date(event.start);
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Stockholm' }).format(start);
  if (event.allDay) return date + ' · All day';
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm' }).format(start);
  const end = new Date(event.end);
  const sameDay = start.toDateString() === end.toDateString();
  const endTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(end);
  return date + ' · ' + time + (sameDay ? '–' + endTime : '');
}

export function CalendarScreen({ onBack }: { onBack: () => void }) {
  const { activate } = useFocusManager();
  const [data, setData] = useState<CalendarData>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    setError(undefined);
    void api<CalendarData>('/api/calendar')
      .then(next => setData(next))
      .catch(reason => setError(reason instanceof Error ? reason.message : 'Calendar unavailable'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);
  useSoftkeys({
    center: { label: 'Open', onPress: activate },
    right: { label: 'Back', onPress: onBack },
  }, [activate, onBack]);

  return (
    <main class={styles.screen}>
      <header>Google Calendar</header>
      <section class={styles.content}>
        <FocusButton id="calendar-refresh" class={styles.refresh} autoFocus onClick={load}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </FocusButton>
        {error && <p class={styles.error}>{error}</p>}
        {data?.events.map(event => (
          <FocusButton
            id={`calendar-${event.id}`}
            class={selected === event.id ? styles.selected : styles.event}
            onClick={() => setSelected(selected === event.id ? undefined : event.id)}
          >
            <strong>{event.title}</strong>
            <span>{formatDate(event)}</span>
            {event.calendar && <small>{event.calendar}</small>}
            {selected === event.id && <>
              {event.location && <small>{event.location}</small>}
              {event.description && <small class={styles.description}>{event.description}</small>}
            </>}
          </FocusButton>
        ))}
        {data && data.events.length === 0 && <p class={styles.empty}>No events found in the last 30 days or next 12 months.</p>}
        {data && <small class={styles.updated}>Updated {new Date(data.updatedAt).toLocaleTimeString()}</small>}
      </section>
    </main>
  );
}
