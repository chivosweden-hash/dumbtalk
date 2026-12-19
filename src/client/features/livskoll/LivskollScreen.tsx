import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api/client';
import { FocusButton } from '../../components/FocusButton';
import { useFocusManager } from '../../platform/Focus';
import { useSoftkeys } from '../../platform/Softkeys';
import styles from '../calendar/CalendarScreen.module.scss';

type Entry = { kind: 'task'|'event'|'subscription'; title: string; date: string; time: string;
  deadline: string; done: boolean; amount: number|null; extra: number; period: 'month'|'year'|'quarter'|'week'; status: string };
type Snapshot = { updatedAt: string; items: Entry[]; security?: {alerts:number;checkedAt:number}|null };
type Filter = 'overview'|'task'|'event'|'subscription';

export function LivskollScreen({onBack}: {onBack: () => void}) {
  const {activate} = useFocusManager();
  const [data,setData] = useState<Snapshot>();
  const [error,setError] = useState('');
  const [filter,setFilter] = useState<Filter>('overview');
  const load = () => {
    setError('');
    void api<Snapshot>('/api/livskoll/overview').then(setData)
      .catch(() => setError('Ingen delad översikt. Kontrollera anslutningen i Livskoll.'));
  };
  useEffect(load, []);
  useSoftkeys({center:{label:'Select',onPress:activate},right:{label:'Back',onPress:onBack}},[activate,onBack]);
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const labels: Record<Filter,string> = {overview:'Översikt',task:'Uppgifter',event:'Kalender',subscription:'Abonnemang'};
  const items = (data?.items || []).filter(i => filter === 'overview'
    ? (i.kind === 'task' && !i.done) || (i.kind === 'event' && i.date >= today) || (i.kind === 'subscription' && i.status === 'active')
    : i.kind === filter && (i.kind !== 'task' || !i.done))
    .sort((a,b) => (a.date || a.deadline || '9999').localeCompare(b.date || b.deadline || '9999'));
  return <main class={styles.screen}><header>Livskoll</header><section class={styles.content}>
    <FocusButton id="livskoll-refresh" autoFocus class={styles.refresh} onClick={load}>Uppdatera</FocusButton>
    {(['overview','task','event','subscription'] as Filter[]).map(f=><FocusButton key={f} id={'livskoll-'+f}
      class={filter===f?styles.selected:styles.event} onClick={()=>setFilter(f)}>{labels[f]}</FocusButton>)}
    {error && <p class={styles.error}>{error}</p>}
    {filter==='overview' && data && <p>Säkerhet · {data.security
      ? data.security.alerts+' olästa varningar vid senaste kontrollen' : 'Status saknas'}</p>}
    {items.slice(0,200).map((i,n)=><div key={n} class={styles.event}><strong>{i.title}</strong><br/>
      <small>{labels[i.kind]} · {i.kind==='subscription'
        ? (i.amount===null?'Belopp saknas':(i.amount+i.extra)+' kr / '+({month:'månad',year:'år',quarter:'kvartal',week:'vecka'}[i.period]||i.period))
        : [i.date||i.deadline,i.time].filter(Boolean).join(' ')}</small></div>)}
    {data && !items.length && <p>Inga poster här.</p>}
    {data && <small class={styles.updated}>Delad {new Date(data.updatedAt).toLocaleString('sv-SE',{timeZone:'Europe/Stockholm'})}</small>}
  </section></main>;
}
