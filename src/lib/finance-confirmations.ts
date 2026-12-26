import type { FinanceSnapshot, FinanceUser, Transaction } from "@/lib/types";

export function getConfirmationStatus(transaction: Transaction) {
  return transaction.confirmationStatus === "confirmed" || transaction.confirmationStatus === "rejected" ? transaction.confirmationStatus : "pending";
}
export function isValidConfirmationTransaction(item:Transaction) {
  return Number.isFinite(item.amount)&&item.amount>0&&item.amount<=999999999999.99&&Math.abs(item.amount*100-Math.round(item.amount*100))<0.000001&&["EUR","BRL","USD"].includes(item.currency)&&/^\d{4}-\d{2}-\d{2}$/.test(item.date)&&Number.isFinite(Date.parse(item.date))&&new Date(`${item.date}T00:00:00Z`).toISOString().slice(0,10)===item.date;
}
export function getConfirmedTransactions(transactions: Transaction[]) {
  return transactions.filter((item) => getConfirmationStatus(item) === "confirmed"&&isValidConfirmationTransaction(item));
}
export function getPendingTransactions(transactions: Transaction[], userId: string, groupId: string) {
  return transactions.filter((item) => item.walletUserId === userId && item.groupId === groupId && getConfirmationStatus(item) === "pending");
}
export function notifyFinanceChanged() {
  if(typeof window!=="undefined" && typeof window.dispatchEvent==="function")window.dispatchEvent(new Event("euroap:finance-changed"));
}
export function transactionOriginKey(item: Pick<Transaction,"originKind"|"originId"|"originItemId">) {
  return item.originKind && item.originId ? JSON.stringify([item.originKind,item.originId,item.originItemId??""]) : undefined;
}

// Import real receipt allocations, never a title's expected amount or a balance inferred from status.
export function importLocalReceiptTransactions(snapshot: FinanceSnapshot, people: FinanceUser[], read: (key:string)=>string|null): Transaction[] {
  const groupId=snapshot.profile.groupId;
  const existing=new Set(snapshot.transactions.map(transactionOriginKey).filter(Boolean));
  const created:Transaction[]=[];
  function queue(originKind:NonNullable<Transaction["originKind"]>,originId:string,originItemId:string,owner:string,amount:number,currency:string,date:string,description:string,method?:string) {
    const person=people.find((p)=>p.id===owner && p.groupId===groupId);
    if(!person || !Number.isFinite(amount) || amount<=0 || !["EUR","BRL","USD"].includes(currency) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)!==date)return;
    const key=transactionOriginKey({originKind,originId,originItemId})!;
    if(existing.has(key))return;
    const now=new Date().toISOString();
    created.push({id:`receipt-${key}`,userId:person.id,groupId,walletUserId:person.id,walletUserName:person.name,type:"income",description,amount,currency:currency as Transaction["currency"],category:originKind==="work_payment"?"Salário":"Cliente",paymentMethod:method,source:originKind==="work_payment"?"Pagamento de horas":"Recebimento de título",date,createdByUserId:"system",createdByName:"Sistema",updatedByUserId:"system",updatedByName:"Sistema",createdAt:now,updatedAt:now,confirmationStatus:"pending",confirmationRevision:1,originKind,originId,originItemId});
    existing.add(key);
  }
  const ledgerRaw=read(`financeos:ledger:${groupId}`);
  if(ledgerRaw) {
    const ledger=JSON.parse(ledgerRaw) as {payments?:{id:string;groupId:string;amount:number;currency:string;receivedAt:string}[];paymentItems?:{paymentId:string;receivableId:string;appliedAmount:number}[];receivables?:{id:string;groupId:string;appUserId:string;currency:string;workOrService:string}[]};
    for(const payment of ledger.payments??[]) {
      if(payment.groupId!==groupId)continue;
      const allocations=(ledger.paymentItems??[]).filter(item=>item.paymentId===payment.id);
      if(!allocations.length || new Set(allocations.map(item=>item.receivableId)).size!==allocations.length || allocations.some(item=>!Number.isFinite(Number(item.appliedAmount))||Number(item.appliedAmount)<=0) || Math.round(allocations.reduce((sum,item)=>sum+Number(item.appliedAmount),0)*100)/100!==Number(payment.amount))continue;
      if(allocations.some(item=>!ledger.receivables?.some(title=>title.id===item.receivableId&&title.groupId===groupId&&title.currency===payment.currency)))continue;
      for(const allocation of allocations) {
        const title=ledger.receivables!.find(r=>r.id===allocation.receivableId)!;
        queue("receivable_payment",payment.id,title.id,title.appUserId,Number(allocation.appliedAmount),payment.currency,payment.receivedAt,`Recebimento: ${title.workOrService}`);
      }
    }
  }
  const workRaw=read(`euroap:work-management:${groupId}`);
  if(workRaw) {
    const ledger=JSON.parse(workRaw) as {payments?:{id:string;workerId:string;groupId:string;amount:number;currency:string;paidOn:string;method:string;entrySnapshot?:{workDate?:string}}[]};
    for(const payment of ledger.payments??[])if(payment.groupId===groupId)queue("work_payment",payment.id,"",payment.workerId,Number(payment.amount),payment.currency,payment.paidOn,`Pagamento de horas${payment.entrySnapshot?.workDate?` · ${payment.entrySnapshot.workDate}`:""}`,payment.method);
  }
  return created;
}
