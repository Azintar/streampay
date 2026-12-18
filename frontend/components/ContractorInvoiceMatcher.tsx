"use client";
import {useEffect,useState} from "react";
import {formatAmount} from "@/lib/format";
import {matchInvoice,streamedDuringPeriod} from "@/lib/payroll/matching";
import type {StreamView} from "@/lib/stream-types";
type Invoice={id:string;reference:string;start:string;end:string;amount:string;note:string;reconciled:boolean};
export default function ContractorInvoiceMatcher({stream,decimals,assetCode}:{stream:StreamView;decimals:number;assetCode:string}){
 const key=`streampay:invoice-reconciliation:${stream.id}`;
 const [reference,setReference]=useState(""),[start,setStart]=useState(""),[end,setEnd]=useState(""),[amount,setAmount]=useState(""),[note,setNote]=useState(""),[items,setItems]=useState<Invoice[]>([]),[error,setError]=useState("");
 useEffect(()=>{try{setItems(JSON.parse(window.localStorage.getItem(key)||"[]") as Invoice[])}catch{setItems([])}},[key]);
 let result:null|{earned:bigint;variance:bigint;variancePercent:number|null;classification:string}=null;
 if(start&&end&&/^\d+$/.test(amount)){const a=Math.floor(new Date(start).getTime()/1000),b=Math.floor(new Date(end).getTime()/1000);if(Number.isFinite(a)&&Number.isFinite(b)&&b>a){const earned=streamedDuringPeriod(BigInt(stream.deposit),stream.startTime,stream.endTime,a,b),m=matchInvoice(BigInt(amount),earned);result={earned,...m}}}
 function save(next:Invoice[]){setItems(next);try{localStorage.setItem(key,JSON.stringify(next))}catch{setError("Unable to save in browser storage.")}}
 function add(){setError("");if(!result){setError("Enter a valid amount and period.");return}const startMs = new Date(start).getTime(), endMs = new Date(end).getTime();
 if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
   setError("Invoice end must be later than its start."); return;
 }
 if (items.some(x => {
   const oldStart = new Date(x.start).getTime(), oldEnd = new Date(x.end).getTime();
   return Number.isFinite(oldStart) && Number.isFinite(oldEnd) && startMs < oldEnd && oldStart < endMs;
 })) { setError("This invoice period overlaps an existing invoice for the stream."); return; }save([{id:String(Date.now()),reference,start,end,amount,note,reconciled:false},...items]);setReference("");setStart("");setEnd("");setAmount("");setNote("")}
 return <section className="card" aria-labelledby="invoice-matcher-title"><h2 id="invoice-matcher-title">Contractor invoice matching</h2><p className="muted">Advisory only: no transactions are submitted and no stream is changed.</p>
 <label>Invoice reference (optional)<input value={reference} onChange={e=>setReference(e.target.value)}/></label><label>Period start<input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label><label>Period end<input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label><label>Invoice amount ({assetCode})<input inputMode="numeric" value={amount} onChange={e=>setAmount(e.target.value)}/></label><label>Reconciliation note<textarea value={note} onChange={e=>setNote(e.target.value)}/></label>
 {result&&<div aria-live="polite"><p>Streamed in clamped period: {formatAmount(result.earned,decimals)} {assetCode}</p><p>Variance: {formatAmount(result.variance,decimals)} {assetCode} {result.variancePercent===null?"(percentage unavailable)":`(${result.variancePercent.toFixed(2)}%)`}</p><strong>{result.classification}</strong></div>}
 <p className="muted">Withdrawals cannot be assigned to a period from the current cumulative withdrawn snapshot. Paused intervals and mid-period rate changes are not exposed by this read model; this linear estimate must be checked against dated ledger events before reconciliation.</p>{error&&<p role="alert" className="err">{error}</p>}<button type="button" onClick={add}>Save invoice</button><h3>Saved invoices</h3>{items.length===0?<p>No invoices saved.</p>:<ul>{items.map(x=><li key={x.id}><strong>{x.reference||"Invoice"}</strong> — {x.start} to {x.end}, {x.amount} units {x.note&&<p>{x.note}</p>}<button type="button" onClick={()=>save(items.map(v=>v.id===x.id?{...v,reconciled:!v.reconciled}:v))}>{x.reconciled?"Mark pending":"Mark reconciled"}</button> — {x.reconciled?"Reconciled":"Pending"}</li>)}</ul>}</section>
}
