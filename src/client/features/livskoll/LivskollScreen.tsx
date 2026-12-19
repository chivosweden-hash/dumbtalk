import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api/client';
import { FocusButton } from '../../components/FocusButton';
import { FocusInput } from '../../components/FocusInput';
import { useFocusable, useFocusManager } from '../../platform/Focus';
import { useSoftkeys } from '../../platform/Softkeys';
import styles from '../calendar/CalendarScreen.module.scss';

type Entry={id?:string;source?:'local'|'google';kind:'task'|'event'|'subscription'|'note';title:string;body?:string;
  date:string;time:string;deadline:string;done:boolean;amount:number|null;extra:number;period:string;status:string};
type EventInfo={kind:string;lastAt:number;count:number;alert:boolean};
type Snapshot={updatedAt:string;items:Entry[];editing?:boolean;pending?:{target:string;source:string}[];
  security?:{alerts:number;checkedAt:number;events?:EventInfo[]}|null;results?:{result:string}[]};
type Filter='overview'|'task'|'event'|'subscription'|'note'|'security';
const labels:Record<Filter,string>={overview:'Översikt',task:'Uppgifter',event:'Kalender',subscription:'Abonnemang',note:'Anteckningar',security:'Säkerhet'};
const securityLabels:Record<string,string>={access_denied:'Avvisad inloggning',origin_rejected:'Avvisat sparförsök',
  invalid_write:'Ogiltig sparbegäran',plaintext_rejected:'Okrypterat sparande avvisat',unlock_failed:'Misslyckad upplåsning',
  unlock_alarm:'Upprepade upplåsningsfel',test:'Testvarning'};

function NoteInput({value,onInput}:{value:string;onInput:(v:string)=>void}){
  const ref=useFocusable({id:'livskoll-body'});
  return <textarea ref={ref} value={value} maxLength={6000} rows={8} onInput={e=>onInput(e.currentTarget.value)}
    onKeyDown={e=>{if(e.key.startsWith('Arrow'))e.stopPropagation()}}/>;
}
export function LivskollScreen({onBack}:{onBack:()=>void}){
  const {activate}=useFocusManager();
  const [data,setData]=useState<Snapshot>(),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [filter,setFilter]=useState<Filter>('overview'),[selected,setSelected]=useState<Entry>(),[editing,setEditing]=useState(false);
  const [title,setTitle]=useState(''),[body,setBody]=useState(''),[page,setPage]=useState(0),[busy,setBusy]=useState(false);
  const load=()=>{setError('');void api<Snapshot>('/api/livskoll/overview').then(setData)
    .catch(()=>setError('Ingen delad översikt. Kontrollera anslutningen i Livskoll.'))};
  useEffect(load,[]);
  const back=()=>{if(editing){setEditing(false);return}if(selected){setSelected(undefined);return}onBack()};
  useSoftkeys({center:{label:editing?'Select':'Select',onPress:activate},right:{label:'Back',onPress:back}},[activate,back,editing,selected]);
  const pending=(i:Entry)=>data?.pending?.some(p=>p.target===i.id&&p.source===i.source);
  const queue=async(i:Entry,action:object)=>{
    if(busy||!i.id||!i.source)return;
    setBusy(true);setError('');setNotice('');
    try{await api('/api/livskoll/action',{method:'POST',body:JSON.stringify({target:i.id,source:i.source,...action})});
      setNotice('Ändringen väntar på Livskoll. Öppna och lås upp valvet för synkning.');
      setEditing(false);setSelected(undefined);load();
    }catch{setError('Ändringen kunde inte köas. Uppdatera och försök igen.')}
    finally{setBusy(false)}
  };
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const items=(data?.items||[]).filter(i=>filter==='overview'
    ?(i.kind==='task'&&!i.done)||(i.kind==='event'&&i.date>=today)||(i.kind==='subscription'&&i.status==='active')
    :i.kind===filter).sort((a,b)=>(a.date||a.deadline||'9999').localeCompare(b.date||b.deadline||'9999'));
  const choose=(f:Filter)=>{setFilter(f);setPage(0);setNotice('')};
  return <main class={styles.screen}><header>Livskoll</header><section class={styles.content}>
    {error&&<p class={styles.error}>{error}</p>}{notice&&<p>{notice}</p>}
    {selected?<>{editing?<><label>Rubrik</label><FocusInput id="livskoll-title" value={title} maxLength={160}
      onInput={e=>setTitle(e.currentTarget.value)} onKeyDown={e=>{if(e.key.startsWith('Arrow'))e.stopPropagation()}}/>
      {selected.kind==='note'&&<><label>Text</label><NoteInput value={body} onInput={setBody}/></>}
      <FocusButton id="livskoll-save" onClick={()=>void queue(selected,{kind:'edit',title,...(selected.kind==='note'?{body}:{})})}>Spara ändring</FocusButton>
      <FocusButton id="livskoll-cancel" onClick={()=>setEditing(false)}>Avbryt</FocusButton></>:<>
      <h2>{selected.title}</h2>{selected.body&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{selected.body}</p>}
      <p>{[selected.date||selected.deadline,selected.time].filter(Boolean).join(' ')}</p>
      {data?.editing&&selected.id&&!pending(selected)&&<>
        {selected.kind==='task'&&<FocusButton id="livskoll-done" onClick={()=>void queue(selected,{kind:'done',done:!selected.done})}>
          {selected.done?'Markera som inte klar':'Markera som klar'}</FocusButton>}
        {selected.source==='local'&&<FocusButton id="livskoll-edit" onClick={()=>{setTitle(selected.title);setBody(selected.body||'');setEditing(true)}}>Redigera</FocusButton>}
      </>}
      {pending(selected)&&<p>Ändring väntar på synkning.</p>}
      <FocusButton id="livskoll-detail-back" onClick={()=>setSelected(undefined)}>Tillbaka</FocusButton>
    </>}</>:<>
      <FocusButton id="livskoll-refresh" autoFocus class={styles.refresh} onClick={load}>Uppdatera</FocusButton>
      {(Object.keys(labels) as Filter[]).map(f=><FocusButton key={f} id={'livskoll-'+f}
        class={filter===f?styles.selected:styles.event} onClick={()=>choose(f)}>{labels[f]}</FocusButton>)}
      {filter==='security'?<>{data?.security?<><p>{data.security.alerts} olästa varningar vid senaste kontrollen.</p>
        <small>{new Date(data.security.checkedAt).toLocaleString('sv-SE')}</small>
        {(data.security.events||[]).map((e,n)=><p key={n}>{securityLabels[e.kind]||'Säkerhetshändelse'} · {e.count}<br/>
          {new Date(e.lastAt).toLocaleString('sv-SE')}</p>)}
        {!data.security.events&&<p>Aktivera delning av säkerhetshändelser i Livskoll.</p>}</>:<p>Säkerhetsstatus saknas.</p>}</>:
      <>{items.slice(page*100,(page+1)*100).map((i,n)=><FocusButton key={(i.id||i.title)+n} id={'livskoll-item-'+n}
        class={styles.event} onClick={()=>setSelected(i)}><strong>{i.kind==='task'?(i.done?'☑ ':'☐ '):''}{i.title}</strong>
        <small>{labels[i.kind]} · {i.kind==='subscription'?(i.amount===null?'Belopp saknas':(i.amount+i.extra)+' kr / '+i.period):
          [i.date||i.deadline,i.time].filter(Boolean).join(' ')}{pending(i)?' · Väntar':''}</small></FocusButton>)}
        {data&&!items.length&&<p>Inga poster här.</p>}
        {page>0&&<FocusButton id="livskoll-prev" onClick={()=>setPage(page-1)}>Föregående</FocusButton>}
        {(page+1)*100<items.length&&<FocusButton id="livskoll-next" onClick={()=>setPage(page+1)}>Nästa</FocusButton>}
      </>}
      {data?.results?.some(r=>r.result==='conflict')&&<p class={styles.error}>En ändring kunde inte tillämpas eftersom posten hade ändrats.</p>}
      {data&&<small class={styles.updated}>Delad {new Date(data.updatedAt).toLocaleString('sv-SE',{timeZone:'Europe/Stockholm'})}</small>}
    </>}
  </section></main>;
}
