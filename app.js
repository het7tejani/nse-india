// Holdings front end. The server keeps accounts; each account holds people,
// and each person has their own holdings, sales and value history.
(() => {
'use strict';
let user=null,authMode='login',authEpoch=0;
const fmt=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:2,maximumFractionDigits:2});
const pct=n=>`${n>=0?'+':''}${n.toFixed(2)}%`;
const money=n=>`${n>0?'+':''}${fmt.format(n)}`;
const lakh=n=>{const v=Number(n)||0;return v>=10000000?`₹${(v/10000000).toFixed(2)} Cr`:v>=100000?`₹${(v/100000).toFixed(2)} L`:`₹${Math.round(v).toLocaleString('en-IN')}`};
let members=[],holdings=[],quotes={},sales=[],sectors={},snapshots=[];
let groups=[],currentGroupId='',allMembers=[],allHoldings=[],allSales=[],allSnapshots=[];
let salesError='',snapshotError='';let sellIndex=null;let loading=false;let lastUpdate=null;let editing=null;let timer;let selectedStock=null,searchSeq=0,searchTimer;
let marketMovers=null,moversState='idle',moversError='';
let picks=null,picksState='idle',picksError='';
let chartRange='1y',chartScope='',chartResize;
let pendingHoldingAfterPerson=false;
const $=id=>document.getElementById(id);
function explain(error){return error?.message || 'Something went wrong. Try again.'}
async function api(path,options){const response=await fetch(path,Object.assign({credentials:'same-origin',headers:{'content-type':'application/json'}},options||{}));const text=await response.text();let body=null;try{body=text?JSON.parse(text):null}catch{body=null}if(!response.ok){const error=new Error(body&&body.error?body.error:`Request failed (${response.status})`);error.status=response.status;error.code=body&&body.code;throw error}return body}
async function describe(error){const msg=explain(error);if(!navigator.onLine)return 'You are offline. Reconnect and try again.';if(/failed to fetch|networkerror|load failed|network request failed/i.test(msg))return 'Could not reach the portfolio service. Check your connection and try again.';return msg}

// ---------- routes ----------
const ROUTES=['overview','action','target','people','holdings','sectors','history'];
function currentRoute(){
 const path=location.pathname.replace(/\/+$/,'')||'/';
 if(path==='/'||path==='/overview')return {name:'overview'};
 if(path==='/people')return {name:'people'};
 const person=path.match(/^\/people\/([\w-]+)$/);
 if(person)return {name:'person',id:person[1]};
 const plain=path.replace(/^\//,'');
 if(ROUTES.includes(plain))return {name:plain};
 return {name:'overview'};
}
function navigate(path,replace){
 if(location.pathname===path){render();return}
 history[replace?'replaceState':'pushState']({},'',path);render();
}
function showPage(name){
 for(const id of ['pageOverview','pageAction','pageTarget','pagePeople','pagePerson','pageHoldings','pageSectors','pageHistory'])$(id).hidden=true;
 const map={overview:'pageOverview',action:'pageAction',target:'pageTarget',people:'pagePeople',person:'pagePerson',holdings:'pageHoldings',sectors:'pageSectors',history:'pageHistory'};
 $(map[name]||'pageOverview').hidden=false;
 const nav={overview:'navOverview',action:'navAction',target:'navTarget',people:'navPeople',person:'navPeople',holdings:'navHoldings',sectors:'navSectors',history:'navHistory'};
 const bottom={overview:'bnavOverview',action:'bnavAction',target:'bnavTarget',people:'bnavPeople',person:'bnavPeople',holdings:'bnavHoldings',sectors:'bnavSectors',history:'bnavHistory'};
 for(const key of ['navOverview','navAction','navTarget','navPeople','navHoldings','navSectors','navHistory'])$(key).classList.toggle('active',nav[name]===key);
 for(const key of ['bnavOverview','bnavAction','bnavTarget','bnavPeople','bnavHoldings','bnavSectors','bnavHistory']){const el=$(key);if(el)el.classList.toggle('active',bottom[name]===key)}
 document.title=(name==='overview'?'Portfolio':name[0].toUpperCase()+name.slice(1))+' | Holdings';
}
document.addEventListener('click',event=>{
 const link=event.target.closest('a[data-route]');
 if(!link)return;
 if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;
 event.preventDefault();navigate(link.getAttribute('href'));
});
window.addEventListener('popstate',()=>render());

// ---------- data ----------
async function loadHoldings(){
 const epoch=authEpoch;
 let data;
 try{data=await api('/api/app')}catch(error){
  if(epoch!==authEpoch)return;
  if(error.status===401||error.status===409){await showSession(false);$('authError').textContent=error.message;return}
  $('status').textContent='Could not load holdings: '+explain(error);$('dot').className='dot bad';return;
 }
 if(epoch!==authEpoch)return;
 groups=(data.groups||[]).map(g=>({id:g.id,name:g.name}));
 allMembers=(data.members||[]).map(m=>({id:m.id,name:m.name,groupId:m.groupId||''}));
 allHoldings=(data.holdings||[]).map(row=>({id:row.id,memberId:row.memberId,symbol:row.symbol,name:row.name||'',quantity:Number(row.quantity),buyPrice:Number(row.buyPrice)}));
 allSales=(data.sales||[]).map(x=>({id:x.id,memberId:x.memberId,symbol:x.symbol,quantity:Number(x.quantity),buy_price:Number(x.buy_price),sell_price:Number(x.sell_price),sold_at:x.sold_at}));
 allSnapshots=(data.snapshots||[]).map(x=>({market_day:x.day,value:Number(x.value),invested:Number.isFinite(Number(x.invested))&&Number(x.invested)>0?Number(x.invested):null,groupId:x.groupId||''}));
 scopeToGroup();
 salesError='';snapshotError='';quotes={};lastUpdate=null;
 fillGroupSwitch();
 if(groups.length>1&&!savedGroup())pickGroup();
 await loadSectors();render();refresh();loadResearch();loadMarketMovers();loadPicks();
}
async function showSession(signedIn,account){
 authEpoch++;user=signedIn?(account||{name:'',email:''}):null;members=[];holdings=[];quotes={};sales=[];sectors={};snapshots=[];lastUpdate=null;
 $('bootStatus').hidden=true;$('authPanel').hidden=!!user;$('dashboard').hidden=!user;$('publicHeader').hidden=!!user;
 $('sidebarName').textContent=user?(user.name||'Your portfolio'):'';$('sidebarEmail').textContent=user?(user.email||''):'';
 document.body.classList.toggle('signed-out',!user);
 if(!user){const dlg=$('groupDialog');if(dlg&&dlg.open)dlg.close()}
 if(user){render();await loadHoldings()}else{$('authPassword').value='';$('authCode').value='';render()}
}
function setAuthMode(mode){
 authMode=mode;
 const signup=mode==='signup';
 $('authTitle').textContent=signup?'Create account':'Sign in';
 $('authSubmit').textContent=signup?'Create account':'Sign in';
 $('nameField').hidden=!signup;$('codeField').hidden=!signup;
 $('authName').required=signup;$('authCode').required=signup;
 $('authPassword').autocomplete=signup?'new-password':'current-password';
 $('authHint').textContent=signup?'Sign-up also needs the developer code.':'Sign in with the email and password you registered.';
 $('authSwitch').textContent=signup?'Already have an account? Sign in':'New here? Create an account';
 $('authError').textContent='';
}
async function init(){
 try{
  const info=await api('/api/app?status=1');
  if(!info.configured){setAuthMode('login');$('authSubmit').disabled=true;$('authError').textContent='This app is not connected to its data store yet. Add GITHUB_TOKEN in the Vercel project settings, then redeploy.';$('bootStatus').hidden=true;$('authPanel').hidden=false;$('publicHeader').hidden=false;return}
  setAuthMode('login');
  if(info.signedIn)await showSession(true,info.user);else await showSession(false);
 }catch(error){$('bootStatus').hidden=true;$('authPanel').hidden=false;$('publicHeader').hidden=false;$('authError').textContent=await describe(error)}
}
$('authSwitch').onclick=()=>setAuthMode(authMode==='signup'?'login':'signup');
$('authForm').onsubmit=async event=>{
 event.preventDefault();
 $('authSubmit').disabled=true;$('authError').textContent='';
 try{
  const payload=authMode==='signup'
   ?{action:'signup',name:$('authName').value,email:$('authEmail').value,password:$('authPassword').value,devCode:$('authCode').value}
   :{action:'login',email:$('authEmail').value,password:$('authPassword').value};
  const result=await api('/api/app',{method:'POST',body:JSON.stringify(payload)});
  $('authPassword').value='';$('authCode').value='';
  await showSession(true,result.user);
 }catch(error){
  if(error.status===409&&authMode==='signup'){setAuthMode('login');$('authError').textContent=error.message}
  else $('authError').textContent=await describe(error);
 }finally{$('authSubmit').disabled=false}
};
$('bnavLogout').onclick=()=>$('signOut').click();
$('signOut').onclick=async()=>{try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'logout'})})}catch{}await showSession(false)};

// ---------- rendering ----------
function groupStore(){return 'np_group:'+(user&&user.email?user.email:'default')}
function savedGroup(){try{return localStorage.getItem(groupStore())||''}catch{return ''}}
function saveGroup(id){try{localStorage.setItem(groupStore(),id)}catch{}}
function scopeToGroup(){
 if(!groups.length){currentGroupId='';members=[];holdings=[];sales=[];snapshots=[];return}
 if(!groups.some(g=>g.id===currentGroupId)){
  const saved=savedGroup();
  currentGroupId=groups.some(g=>g.id===saved)?saved:groups[0].id;
 }
 chartScope='';
 members=allMembers.filter(m=>m.groupId===currentGroupId);
 const ids=new Set(members.map(m=>m.id));
 holdings=allHoldings.filter(h=>ids.has(h.memberId));
 sales=allSales.filter(x=>ids.has(x.memberId));
 snapshots=allSnapshots.filter(s=>(s.groupId||'')===currentGroupId);
}
function fillGroupSwitch(){
 const select=$('groupSwitch');if(!select)return;
 select.replaceChildren();
 for(const group of groups){const option=document.createElement('option');option.value=group.id;option.textContent=group.name;select.append(option)}
 select.value=currentGroupId;
 select.onchange=()=>{currentGroupId=select.value;saveGroup(currentGroupId);quotes={};researchState='idle';for(const key of Object.keys(research))delete research[key];scopeToGroup();render();refresh();loadResearch()};
}
function pickGroup(){
 const dialog=$('groupDialog');if(!dialog||!groups.length)return;
 const list=$('groupChoices');list.replaceChildren();
 for(const group of groups){
  const people=allMembers.filter(m=>m.groupId===group.id).length;
  const button=document.createElement('button');button.type='button';button.className='group-choice';
  const name=document.createElement('span');name.textContent=group.name;
  const count=document.createElement('small');count.textContent=people+' '+(people===1?'person':'people');
  button.append(name,count);
  button.onclick=()=>{currentGroupId=group.id;saveGroup(group.id);scopeToGroup();dialog.close();fillGroupSwitch();render();refresh();loadResearch()};
  list.append(button);
 }
 const foot=document.createElement('div');foot.className='group-foot';
 const create=document.createElement('button');create.type='button';create.className='linkbtn';create.textContent='Create another group';
 create.onclick=()=>{dialog.close();openNewGroup()};
 foot.append(create);list.append(foot);
 if(!dialog.open)dialog.showModal();
}
function memberName(id){const m=members.find(x=>x.id===id);return m?m.name:'—'}
function baseSymbol(symbol){return String(symbol||'').replace(/\.(NS|BO)$/,'')}
function exchangeOf(h){return /\.BO$/i.test(String(h&&h.symbol||''))?'BSE':'NSE'}
function quoteOf(h){const q=quotes[h.symbol];return q&&Number.isFinite(q.price)?q:null}
function setValue(id,value,kind){const el=$(id);if(!el)return;el.textContent=value;el.classList.toggle('positive',kind>0);el.classList.toggle('negative',kind<0)}
function cell(text,className,label){const c=document.createElement('span');c.textContent=text;if(className)c.className=className;if(label)c.dataset.label=label;return c}
function totals(rows){
 let invested=0,current=0,day=0,priced=0,dayCount=0,covered=0;
 for(const h of rows){
  invested+=h.quantity*h.buyPrice;
  const q=quoteOf(h);
  if(!q)continue;
  current+=h.quantity*q.price;priced++;covered+=h.quantity*h.buyPrice;
  if(q.previousClose){day+=h.quantity*(q.price-q.previousClose);dayCount++}
 }
 return {invested,current,day,priced,covered,dayCount,pnl:current-covered,
  complete:priced===rows.length&&priced>0,
  dayPct:dayCount&&(current-day)>0?day/(current-day)*100:null};
}
function paintCards(prefix,rows){
 const t=totals(rows),empty=!rows.length;
 setValue(prefix+'invested',fmt.format(t.invested),0);
 const invNote=$(prefix+'investedNote');
 if(invNote)invNote.textContent=empty?'At average buy price':`${lakh(t.invested)} at average buy price`;
 setValue(prefix+'current',empty?fmt.format(0):t.priced?fmt.format(t.current):'—',0);
 const note=$(prefix+'currentNote');
 if(note)note.textContent=empty?'Add holdings to begin':`${lakh(t.current)} · ${t.complete?'all holdings priced':`${t.priced}/${rows.length} priced`}`;
 setValue(prefix+'profit',empty?fmt.format(0):t.priced?money(t.pnl):'—',empty?0:t.pnl);
 const pctEl=$(prefix+'profitPct');
 if(pctEl)pctEl.textContent=empty||!t.priced?'Since purchase':`${pct(t.covered?t.pnl/t.covered*100:0)}${t.complete?'':' · partial'}`;
 setValue(prefix+'dayProfit',empty?fmt.format(0):t.dayCount?money(t.day):'—',t.dayCount?t.day:0);
 const dayPctEl=$(prefix+'dayProfitPct');
 if(dayPctEl)dayPctEl.textContent=empty||t.dayPct===null?'Compared with previous close':`${pct(t.dayPct)} today`;
}
function stockCell(h,showPerson){
 const q=quoteOf(h);
 const wrap=document.createElement('div');wrap.className='c-stock';
 const name=document.createElement('span');name.className='stock-name';
 name.textContent=(q&&q.name)||h.name||baseSymbol(h.symbol);
 const sub=document.createElement('span');sub.className='stock-sub';
 const badge=document.createElement('span');badge.className='exch';badge.textContent=exchangeOf(h);
 sub.append(badge,document.createTextNode(baseSymbol(h.symbol)));
 if(showPerson)sub.append(document.createTextNode(' · '+memberName(h.memberId)));
 wrap.append(name,sub);return wrap;
}
function holdingsHeader(){
 const head=document.createElement('div');head.className='hhead';
 for(const [text,cls] of [['Stock',''],['Qty','num'],['Avg buy','num'],['Price','num'],['Today ₹','num'],['Today %','num'],['Invested','num'],['Value','num'],['P&L','num'],['P&L %','num'],['','c-actions']]){
  const s=document.createElement('span');s.textContent=text;if(cls)s.className=cls;head.append(s);
 }
 return head;
}
function holdingRow(h,i,showPerson){
 const q=quoteOf(h),prev=q&&q.previousClose;
 const change=prev?(q.price-prev)/prev*100:null;
 const dayAmt=q&&prev?h.quantity*(q.price-prev):null;
 const invested=h.quantity*h.buyPrice;
 const value=q?h.quantity*q.price:null;
 const pnl=q?(q.price-h.buyPrice)*h.quantity:null;
 const pnlPct=q?((q.price-h.buyPrice)/h.buyPrice*100):null;
 const row=document.createElement('div');row.className='hrow';
 row.append(stockCell(h,showPerson));
 row.append(cell(String(h.quantity),'num','Qty'));
 row.append(cell(fmt.format(h.buyPrice),'num','Avg buy'));
 row.append(cell(q?fmt.format(q.price):'—','num','Price'));
 row.append(cell(dayAmt===null?'—':money(dayAmt),'num '+(dayAmt>0?'positive':dayAmt<0?'negative':''),'Today ₹'));
 row.append(cell(change===null?'—':pct(change),'num '+(change>0?'positive':change<0?'negative':''),'Today %'));
 row.append(cell(fmt.format(invested),'num','Invested'));
 row.append(cell(value===null?'—':fmt.format(value),'num','Value'));
 row.append(cell(pnl===null?'—':money(pnl),'num '+(pnl>0?'positive':pnl<0?'negative':''),'P&L'));
 row.append(cell(pnlPct===null?'—':pct(pnlPct),'num '+(pnlPct>0?'positive':pnlPct<0?'negative':''),'P&L %'));
 const mob=document.createElement('div');mob.className='c-mob';
 const line=(left,right,tone)=>{
  const l=document.createElement('div');l.className='mob-line';
  const a=document.createElement('span');a.className='muted';a.textContent=left;
  const b=document.createElement('span');b.textContent=right;if(tone)b.className=tone;
  l.append(a,b);return l;
 };
 mob.append(
  line(`Price ${q?fmt.format(q.price):'—'} · Qty ${h.quantity} · Avg ${fmt.format(h.buyPrice)}`, value===null?'Value —':`Value ${fmt.format(value)}`),
  line(`Invested ${fmt.format(invested)}`, change===null?'Today —':`Today ${money(dayAmt)} (${pct(change)})`, dayAmt>0?'positive':dayAmt<0?'negative':''),
  line('Total P&L', pnl===null?'—':`${money(pnl)} (${pct(pnlPct)})`, pnl>0?'positive':pnl<0?'negative':''));
 row.append(mob);
 const actions=document.createElement('div');actions.className='c-actions';
 const edit=document.createElement('button');edit.className='icon-btn';edit.type='button';edit.textContent='Edit';edit.setAttribute('aria-label',`Edit ${h.symbol}`);edit.onclick=()=>open(i);
 const sell=document.createElement('button');sell.className='icon-btn';sell.type='button';sell.textContent='Sell';sell.setAttribute('aria-label',`Sell ${h.symbol}`);sell.onclick=()=>openSell(i);
 const del=document.createElement('button');del.className='icon-btn';del.type='button';del.textContent='Delete';del.setAttribute('aria-label',`Delete ${h.symbol}`);
 del.onclick=async()=>{if(confirm(`Delete ${h.symbol} from ${memberName(h.memberId)}'s holdings?`)){try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'delete',id:h.id})})}catch(error){alert(explain(error));return}await loadHoldings()}};
 actions.append(edit,sell,del);row.append(actions);
 return row;
}
function buildHoldingsTable(entries,showPerson){
 if(!entries.length){
  const box=document.createElement('div');box.className='empty';
  box.textContent='No holdings yet. ';
  const button=document.createElement('button');button.className='button';button.type='button';button.textContent='Add holding';
  button.onclick=()=>open();box.append(button);return box;
 }
 const wrap=document.createElement('div');wrap.className='table-wrap';
 wrap.append(holdingsHeader());
 for(const {h,i} of entries)wrap.append(holdingRow(h,i,showPerson));
 return wrap;
}
function personStats(id){
 const rows=holdings.filter(h=>h.memberId===id),sold=sales.filter(x=>x.memberId===id);
 const t=totals(rows),realized=sold.reduce((sum,x)=>sum+(Number(x.sell_price)-Number(x.buy_price))*Number(x.quantity),0);
 return {rows,sold,realized,...t};
}
function personRow(m){
 const stats=personStats(m.id);
 const row=document.createElement('div');row.className='prow';
 const who=document.createElement('div');who.className='c-person';
 const link=document.createElement('a');link.href='/people/'+m.id;link.setAttribute('data-route','');link.textContent=m.name;
 const sub=document.createElement('span');sub.className='stock-sub';
 sub.textContent=`${stats.rows.length} ${stats.rows.length===1?'stock':'stocks'}${stats.sold.length?` · ${stats.sold.length} sold`:''}`;
 who.append(link,sub);
 row.append(who,
  cell(String(stats.rows.length),'num','Holdings'),
  cell(fmt.format(stats.invested),'num','Invested'),
  cell(stats.priced?fmt.format(stats.current):'—','num','Current value'),
  cell(stats.dayCount?money(stats.day):'—','num '+(stats.day>0?'positive':stats.day<0?'negative':''),'Today'),
  cell(stats.priced?money(stats.pnl):'—','num '+(stats.pnl>0?'positive':stats.pnl<0?'negative':''),'Total P&L'));
 const mob=document.createElement('div');mob.className='c-mob';
 const line=(left,right,tone)=>{
  const l=document.createElement('div');l.className='mob-line';
  const a=document.createElement('span');a.className='muted';a.textContent=left;
  const b=document.createElement('span');b.textContent=right;if(tone)b.className=tone;
  l.append(a,b);return l;
 };
 mob.append(
  line(`Invested ${fmt.format(stats.invested)}`, stats.priced?`Value ${fmt.format(stats.current)}`:'Value —'),
  line(stats.dayCount?`Today ${money(stats.day)}`:'Today —', stats.priced?`P&L ${money(stats.pnl)} (${pct(stats.covered?stats.pnl/stats.covered*100:0)})`:'P&L —', stats.pnl>0?'positive':stats.pnl<0?'negative':''));
 row.append(mob);
 return row;
}
function renderPeople(){
 for(const id of ['personRows','overviewPeople']){
  const root=$(id);if(!root)continue;root.replaceChildren();
  if(!members.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='No people yet. Add a person, then add their holdings.';root.append(empty);continue}
  for(const m of members)root.append(personRow(m));
 }
}
function renderPerson(route){
 const member=members.find(m=>m.id===route.id);
 const title=$('personTitle'),note=$('personNote');
 if(!member){
  title.textContent='Person not found';note.textContent='That person is not in this account.';
  $('personBody').replaceChildren();$('personSaleRows').replaceChildren();
  paintCards('person',[]);$('personCount').textContent='';return;
 }
 const stats=personStats(member.id);
 title.textContent=member.name;
 note.textContent=`${stats.rows.length} ${stats.rows.length===1?'stock':'stocks'} · average buy price and today's movement`;
 paintCards('person',stats.rows);
 $('personCount').textContent=`(${stats.rows.length})`;
 const entries=holdings.map((h,i)=>({h,i})).filter(x=>x.h.memberId===member.id);
 $('personBody').replaceChildren(buildHoldingsTable(entries,false));
 renderSalesInto('personSaleRows','personRealized',stats.sold);
}
function renderHoldings(){
 const t=totals(holdings);
 $('count').textContent=`(${holdings.length})`;
 $('refresh').hidden=!holdings.length;
 $('body').replaceChildren(buildHoldingsTable(holdings.map((h,i)=>({h,i})),true));
 const text=loading?'Updating prices…':!holdings.length?'No holdings yet':lastUpdate?`${t.complete?'Prices updated':'Some prices unavailable'} · ${lastUpdate.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})} IST`:'Waiting for prices';
 for(const [dotId,statusId] of [['dot','status'],['dot2','status2']]){
  const dot=$(dotId),status=$(statusId);
  if(dot)dot.className='dot '+(loading?'':t.complete?'ok':'bad');
  if(status)status.textContent=text;
 }
 const sub=$('overviewSub');
 if(sub)sub.textContent=holdings.length
  ?`${members.length} ${members.length===1?'person':'people'} · ${new Set(holdings.map(h=>h.symbol)).size} stocks · ${marketOpen()?'market open':'market closed'}`
  :'Add your first holding to begin';
}
function renderSalesInto(rootId,totalId,list){
 const root=$(rootId),total=$(totalId);if(!root)return;
 root.replaceChildren();
 const realized=list.reduce((sum,x)=>sum+(Number(x.sell_price)-Number(x.buy_price))*Number(x.quantity),0);
 if(total){
  total.replaceChildren();total.append(document.createTextNode('Realized P&L'));
  const label=document.createElement('strong');label.textContent=money(realized);
  label.className=realized>0?'positive':realized<0?'negative':'';
  total.append(label);
 }
 if(salesError){root.textContent=salesError;return}
 if(!list.length){root.textContent='No sales recorded yet.';return}
 for(const sale of list){
  const pnl=(Number(sale.sell_price)-Number(sale.buy_price))*Number(sale.quantity);
  const row=document.createElement('div');row.className='simple-row';
  const stock=document.createElement('div');
  stock.textContent=sale.symbol+(totalId==='realizedTotal'?' · '+memberName(sale.memberId):'');
  const date=document.createElement('small');
  date.textContent=new Date(sale.sold_at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric'});
  stock.append(date);
  const amount=document.createElement('span');amount.className='muted';
  amount.textContent=`${sale.quantity} × ${fmt.format(Number(sale.sell_price))} (bought ${fmt.format(Number(sale.buy_price))})`;
  const profit=document.createElement('strong');profit.className=(pnl>0?'positive':pnl<0?'negative':'');
  profit.textContent=money(pnl);
  row.append(stock,amount,profit);root.append(row);
 }
}
const share_=n=>`${Number(n||0).toFixed(1)}%`;
function renderSectors(){
 const root=$('sectorRows');if(!root)return;root.replaceChildren();
 if(!holdings.length){root.textContent='Add a holding to see sector allocation.';return}
 const groups=new Map();let total=0;
 for(const h of holdings){
  const label=sectors[h.symbol]||'Unclassified',q=quoteOf(h);
  const g=groups.get(label)||{invested:0,current:0,priced:0};
  g.invested+=h.quantity*h.buyPrice;
  if(q){g.current+=h.quantity*q.price;g.priced+=h.quantity}
  groups.set(label,g);total+=h.quantity*h.buyPrice;
 }
 for(const [name,g] of [...groups].sort((a,b)=>b[1].invested-a[1].invested)){
  const row=document.createElement('div');row.className='simple-row';
  const label=document.createElement('div');label.textContent=name;
  const amounts=document.createElement('span');amounts.className='muted';
  amounts.textContent=`Invested ${fmt.format(g.invested)} · Current ${g.priced?fmt.format(g.current):'—'}`;
  const share=document.createElement('strong');share.textContent=total?share_(g.invested/total*100):'—';
  row.append(label,amounts,share);root.append(row);
 }
}
// ---------- portfolio value chart ----------
const RANGES=[['1m','1M',31],['3m','3M',92],['6m','6M',183],['1y','1Y',366],['all','All',0]];
const SVGNS='http://www.w3.org/2000/svg';
function svgEl(name,attrs){const el=document.createElementNS(SVGNS,name);for(const key in attrs)el.setAttribute(key,attrs[key]);return el}
function shortDay(day){const d=new Date(day+'T00:00:00');return d.toLocaleDateString('en-IN',{day:'numeric',month:'short'})}
function longDay(day){const d=new Date(day+'T00:00:00');return d.toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})}

// One row per trading day for the chosen scope: value, cost, and the profit or
// loss between them. Days recorded before the cost was stored inherit the
// nearest stored cost so the line stays continuous.
function chartRows(){
 const scope=chartScope||currentGroupId;
 const source=scope==='all'?allSnapshots:allSnapshots.filter(s=>(s.groupId||'')===scope);
 const byDay=new Map();
 for(const s of source){
  const day=s.market_day||s.day;if(!day)continue;
  const value=Number(s.value);if(!Number.isFinite(value))continue;
  const invested=Number(s.invested);
  const entry=byDay.get(day)||{day,value:0,invested:0,hasInvested:false};
  entry.value+=value;
  if(Number.isFinite(invested)&&invested>0){entry.invested+=invested;entry.hasInvested=true}
  byDay.set(day,entry);
 }
 const rows=[...byDay.values()].sort((a,b)=>a.day.localeCompare(b.day));
 const fallback=(rows.find(r=>r.hasInvested)||{}).invested;
 let carried=null;
 for(const row of rows){
  if(row.hasInvested)carried=row.invested;else row.invested=carried;
 }
 for(const row of rows)if(!Number.isFinite(row.invested))row.invested=Number.isFinite(fallback)?fallback:null;
 return rows;
}
function sliceRange(rows,days){
 if(!days||rows.length<2)return rows;
 const last=new Date(rows[rows.length-1].day+'T00:00:00');
 const from=new Date(last);from.setDate(from.getDate()-days);
 const kept=rows.filter(row=>new Date(row.day+'T00:00:00')>=from);
 return kept.length>1?kept:rows.slice(-2);
}
function renderChartFilters(){
 const groupRoot=$('chartGroups');
 if(groupRoot){
  groupRoot.replaceChildren();
  const options=[{id:'all',name:'All groups'}].concat(groups.map(g=>({id:g.id,name:g.name})));
  const active=chartScope||currentGroupId;
  if(options.length<2){groupRoot.hidden=true}else{
   groupRoot.hidden=false;
   for(const option of options){
    const button=document.createElement('button');
    button.type='button';button.className='chip'+(option.id===active?' on':'');
    button.textContent=option.name;button.setAttribute('aria-pressed',option.id===active?'true':'false');
    button.onclick=()=>{
     if(option.id==='all'){chartScope='all';renderChartFilters();drawValueChart();return}
     if(option.id!==currentGroupId){
      currentGroupId=option.id;saveGroup(option.id);quotes={};researchState='idle';for(const key of Object.keys(research))delete research[key];
      scopeToGroup();fillGroupSwitch();chartScope=option.id;render();refresh();loadResearch();return;
     }
     chartScope=option.id;renderChartFilters();drawValueChart();
    };
    groupRoot.append(button);
   }
  }
 }
 const rangeRoot=$('chartRanges');
 if(rangeRoot){
  rangeRoot.replaceChildren();
  for(const [key,label,days] of RANGES){
   const button=document.createElement('button');
   button.type='button';button.className='chip'+(key===chartRange?' on':'');
   button.textContent=label;button.setAttribute('aria-pressed',key===chartRange?'true':'false');
   button.onclick=()=>{chartRange=key;renderChartFilters();drawValueChart()};
   rangeRoot.append(button);
  }
 }
}
function tipLine(label,value,className){
 const row=document.createElement('div');
 if(className)row.className=className;
 const key=document.createElement('span');key.textContent=label;
 const val=document.createElement('b');val.textContent=value;
 row.append(key,val);return row;
}
function drawValueChart(){
 const host=$('valueChart'),note=$('chartNote'),head=$('chartHead'),tip=$('chartTip');
 if(!host)return;
 const all=chartRows();
 const days=(RANGES.find(r=>r[0]===chartRange)||RANGES[3])[2];
 const rows=sliceRange(all,days);
 if(note){
  const scope=chartScope||currentGroupId;
  const scopeName=scope==='all'?'all groups':(groups.find(g=>g.id===scope)||{}).name||'this group';
  note.textContent=snapshotError||(all.length?'One point per trading day, recorded while the app is open, for '+scopeName+'. Value is what the holdings were worth that day; cost is what they were bought for, and profit or loss is the gap between the two lines.':'Value history starts once the app has been open during market hours with every holding priced. Nothing is invented to fill the gap.');
 }
 if(head)head.replaceChildren();
 host.replaceChildren();
 if(rows.length<2){
  const empty=svgEl('text',{x:6,y:40,fill:'#80868b','font-size':12,'font-family':'Inter,sans-serif'});
  empty.textContent=all.length?'Not enough recorded days for this range yet.':'No recorded values yet.';
  host.append(empty);
  host.setAttribute('viewBox','0 0 640 80');host.setAttribute('height','80');
  if(tip)tip.hidden=true;
  return;
 }
 const width=Math.max(280,host.clientWidth||host.parentElement.clientWidth||640);
 const height=width<520?210:280;
 host.setAttribute('viewBox',`0 0 ${width} ${height}`);
 host.setAttribute('width',width);host.setAttribute('height',height);
 const pad={l:8,r:8,t:14,b:22};
 const first=rows[0],last=rows[rows.length-1];
 const values=rows.map(r=>r.value);
 const costs=rows.map(r=>r.invested).filter(Number.isFinite);
 const min=Math.min(...values,...(costs.length?costs:[Infinity]));
 const max=Math.max(...values,...(costs.length?costs:[-Infinity]));
 const span=(max-min)||Math.max(max*0.02,1);
 const lo=min-span*0.10,hi=max+span*0.10;
 const x=index=>pad.l+(rows.length===1?0:index/(rows.length-1))*(width-pad.l-pad.r);
 const y=value=>pad.t+(1-(value-lo)/(hi-lo))*(height-pad.t-pad.b);
 const plNow=Number.isFinite(last.invested)?last.value-last.invested:null;
 if(head){
  const left=document.createElement('div');left.className='chart-now';
  const big=document.createElement('span');big.className='chart-big';big.textContent=fmt.format(last.value);
  const delta=document.createElement('span');delta.className='chart-delta '+(plNow>0?'positive':plNow<0?'negative':'');
  delta.textContent=plNow===null?'':`${money(plNow)} (${pct(last.invested?plNow/last.invested*100:0)}) since purchase`;
  left.append(big,delta);
  const right=document.createElement('div');right.className='chart-meta';
  const period=last.value-first.value;
  right.textContent=`${longDay(first.day)} → ${longDay(last.day)} · ${money(period)} (${pct(first.value?period/first.value*100:0)})`;
  head.append(left,right);
 }
 const grid=svgEl('g',{});
 for(let k=0;k<=3;k++){
  const value=lo+(hi-lo)*k/3,gy=y(value);
  grid.append(svgEl('line',{x1:pad.l,x2:width-pad.r,y1:gy,y2:gy,stroke:'#eceff1','stroke-width':1}));
  const label=svgEl('text',{x:pad.l+2,y:gy-4,fill:'#9aa0a6','font-size':10,'font-family':'Inter,sans-serif'});
  label.textContent=lakh(value);grid.append(label);
 }
 host.append(grid);
 // profit/loss band between the two lines
 const band=svgEl('g',{});
 for(let i=0;i<rows.length-1;i++){
  const a=rows[i],b=rows[i+1];
  if(!Number.isFinite(a.invested)||!Number.isFinite(b.invested))continue;
  const gap=((a.value-a.invested)+(b.value-b.invested))/2;
  band.append(svgEl('path',{
   d:`M${x(i)},${y(a.value)} L${x(i+1)},${y(b.value)} L${x(i+1)},${y(b.invested)} L${x(i)},${y(a.invested)} Z`,
   fill:gap>=0?'rgba(19,115,51,.16)':'rgba(197,34,31,.14)'
  }));
 }
 host.append(band);
 // area under the value line
 const valuePath=rows.map((row,i)=>`${i?'L':'M'}${x(i)},${y(row.value)}`).join(' ');
 const gradient=svgEl('linearGradient',{id:'valueFill',x1:0,y1:0,x2:0,y2:1});
 gradient.append(svgEl('stop',{offset:'0%','stop-color':'#1a73e8','stop-opacity':'0.16'}));
 gradient.append(svgEl('stop',{offset:'100%','stop-color':'#1a73e8','stop-opacity':'0'}));
 const defs=svgEl('defs',{});defs.append(gradient);host.append(defs);
 host.append(svgEl('path',{d:`${valuePath} L${x(rows.length-1)},${height-pad.b} L${x(0)},${height-pad.b} Z`,fill:'url(#valueFill)',stroke:'none'}));
 // cost line, then the value line on top
 const costRows=rows.map((row,i)=>Number.isFinite(row.invested)?`${i?'L':'M'}${x(i)},${y(row.invested)}`:'').filter(Boolean).join(' ');
 if(costRows)host.append(svgEl('path',{d:costRows,fill:'none',stroke:'#9aa0a6','stroke-width':1.4,'stroke-dasharray':'4 3'}));
 host.append(svgEl('path',{d:valuePath,fill:'none',stroke:'#1a73e8','stroke-width':2,'stroke-linejoin':'round','stroke-linecap':'round'}));
 host.append(svgEl('circle',{cx:x(rows.length-1),cy:y(last.value),r:3.2,fill:'#1a73e8',stroke:'#fff','stroke-width':1.5}));
 // date labels
 const ticks=[0,Math.floor((rows.length-1)/2),rows.length-1].filter((value,index,list)=>list.indexOf(value)===index);
 for(const index of ticks){
  const label=svgEl('text',{x:x(index),y:height-6,fill:'#9aa0a6','font-size':10,'font-family':'Inter,sans-serif','text-anchor':index===0?'start':index===rows.length-1?'end':'middle'});
  label.textContent=shortDay(rows[index].day);host.append(label);
 }
 // hover crosshair
 const cross=svgEl('line',{x1:0,x2:0,y1:pad.t,y2:height-pad.b,stroke:'#5f6368','stroke-width':1,'stroke-dasharray':'3 3',opacity:0});
 const dot=svgEl('circle',{r:3.4,fill:'#1a73e8',stroke:'#fff','stroke-width':1.5,opacity:0});
 const dotCost=svgEl('circle',{r:3,fill:'#9aa0a6',stroke:'#fff','stroke-width':1.4,opacity:0});
 host.append(cross,dot,dotCost);
 const move=event=>{
  const box=host.getBoundingClientRect();
  const scale=width/box.width;
  const px=(event.clientX-box.left)*scale;
  const ratio=(px-pad.l)/Math.max(1,width-pad.l-pad.r);
  const index=Math.max(0,Math.min(rows.length-1,Math.round(ratio*(rows.length-1))));
  const row=rows[index];
  cross.setAttribute('x1',x(index));cross.setAttribute('x2',x(index));cross.setAttribute('opacity','1');
  dot.setAttribute('cx',x(index));dot.setAttribute('cy',y(row.value));dot.setAttribute('opacity','1');
  if(Number.isFinite(row.invested)){dotCost.setAttribute('cx',x(index));dotCost.setAttribute('cy',y(row.invested));dotCost.setAttribute('opacity','1')}
  else dotCost.setAttribute('opacity','0');
  if(tip){
   const gap=Number.isFinite(row.invested)?row.value-row.invested:null;
   tip.replaceChildren();
   const title=document.createElement('div');title.className='tip-date';title.textContent=longDay(row.day);
   const line1=tipLine('Value',fmt.format(row.value));
   const line2=tipLine('Cost',Number.isFinite(row.invested)?fmt.format(row.invested):'—');
   const line3=tipLine('P&L',gap===null?'—':`${money(gap)} (${pct(row.invested?gap/row.invested*100:0)})`,gap>0?'positive':gap<0?'negative':'');
   tip.append(title,line1,line2,line3);
   tip.hidden=false;
   const leftPx=Math.min(Math.max(x(index)/scale+14,6),box.width-150);
   tip.style.left=leftPx+'px';
   tip.style.top='10px';
  }
 };
 const leave=()=>{cross.setAttribute('opacity','0');dot.setAttribute('opacity','0');dotCost.setAttribute('opacity','0');if(tip)tip.hidden=true};
 host.onpointermove=move;
 host.onpointerleave=leave;
 host.setAttribute('role','img');
 host.setAttribute('aria-label',`Portfolio value from ${longDay(first.day)} to ${longDay(last.day)}: ${fmt.format(last.value)}`);
}
window.addEventListener('resize',()=>{clearTimeout(chartResize);chartResize=setTimeout(drawValueChart,150)});

function moverRows(){
 const map=new Map();
 for(const h of holdings){
  const q=quoteOf(h);if(!q||!q.previousClose)continue;
  const entry=map.get(h.symbol)||{symbol:h.symbol,name:q.name||h.name||baseSymbol(h.symbol),people:new Set()};
  entry.people.add(memberName(h.memberId));map.set(h.symbol,entry);
 }
 const rows=[];
 for(const entry of map.values()){
  const q=quoteOf(entry);
  if(!q||!q.previousClose)continue;
  rows.push({...entry,price:q.price,change:(q.price-q.previousClose)/q.previousClose*100,amount:q.price-q.previousClose});
 }
 return rows;
}
function paintMovers(root,list,emptyText){
 if(!root)return;root.replaceChildren();
 if(!holdings.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='Add a holding to see today\'s movers.';root.append(empty);return}
 if(!list.length){const empty=document.createElement('div');empty.className='empty';empty.textContent=emptyText;root.append(empty);return}
 for(const entry of list){
  const row=document.createElement('div');row.className='mrow';
  const stock=document.createElement('div');stock.className='c-stock';
  const name=document.createElement('span');name.className='stock-name';name.textContent=entry.name;
  const sub=document.createElement('span');sub.className='stock-sub';
  const badge=document.createElement('span');badge.className='exch';badge.textContent=exchangeOf(entry);
  sub.append(badge,document.createTextNode(baseSymbol(entry.symbol)+' · '+[...entry.people].join(', ')));
  stock.append(name,sub);
  const tone=entry.change>0?'positive':'negative';
  row.append(stock,cell(fmt.format(entry.price),'num'),cell(money(entry.amount),'num '+tone),cell(pct(entry.change),'num '+tone));
  root.append(row);
 }
}
function renderMovers(){
 const rows=moverRows();
 paintMovers($('gainersBody'),rows.filter(r=>r.change>0).sort((a,b)=>b.change-a.change).slice(0,10),'No gainers today yet.');
 paintMovers($('losersBody'),rows.filter(r=>r.change<0).sort((a,b)=>a.change-b.change).slice(0,10),'No losers today yet.');
}
// ---------- market movers and the daily screen ----------
function paintMarketMovers(root,list,tone){
 if(!root)return;root.replaceChildren();
 if(!list||!list.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='Nothing to show right now.';root.append(empty);return}
 for(const entry of list){
  const row=document.createElement('div');row.className='mrow';
  const stock=document.createElement('div');stock.className='c-stock';
  const name=document.createElement('span');name.className='stock-name';name.textContent=entry.name;
  const sub=document.createElement('span');sub.className='stock-sub';
  sub.textContent=`${baseSymbol(entry.symbol)} · ${entry.sector||'—'}`;
  stock.append(name,sub);
  const cls='num '+tone;
  row.append(stock,cell(fmt.format(entry.price),'num'),cell(money(entry.change),cls),cell(pct(entry.changePct),cls));
  root.append(row);
 }
}
function renderMarketMovers(){
 const wrap=$('marketMoversWrap'),note=$('marketMoversNote'),foot=$('marketMoversFoot');
 if(!wrap)return;
 if(moversState==='loading'&&!marketMovers){
  wrap.dataset.state='loading';
  paintMarketMovers($('marketGainers'),[],'');
  paintMarketMovers($('marketLosers'),[],'');
  if(note)note.textContent='Loading the market…';
  return;
 }
 if(moversError&&!marketMovers){
  paintMarketMovers($('marketGainers'),[],'');
  paintMarketMovers($('marketLosers'),[],'');
  if(note)note.textContent='Market data unavailable';
  if(foot)foot.textContent=moversError;
  return;
 }
 if(!marketMovers)return;
 paintMarketMovers($('marketGainers'),marketMovers.gainers,'positive');
 paintMarketMovers($('marketLosers'),marketMovers.losers,'negative');
 if(note)note.textContent=`Top 5 gainers and losers · ${marketMovers.universe.label}`;
 if(foot){
  const breadth=marketMovers.breadth||{};
  foot.textContent=`${breadth.up||0} of ${marketMovers.universe.count} stocks in the ${marketMovers.universe.label} are up today, ${breadth.down||0} down. Prices from Yahoo Finance, may be delayed; not the portfolio's own holdings.`;
 }
}
function renderPicks(){
 const root=$('picksBody'),note=$('picksNote'),intro=$('picksIntro'),method=$('picksMethod');
 if(!root)return;
 if(picksState==='loading'&&!picks){
  root.replaceChildren();
  const empty=document.createElement('div');empty.className='empty';empty.textContent='Building today\'s screen…';root.append(empty);
  if(note)note.textContent='Rebuilt daily';
  return;
 }
 if(picksError&&!picks){
  root.replaceChildren();
  const empty=document.createElement('div');empty.className='empty';empty.textContent=picksError;root.append(empty);
  return;
 }
 if(!picks)return;
 root.replaceChildren();
 const day=picks.day?new Date(picks.day+'T00:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'today';
 if(note)note.textContent=`Screened ${day} · rebuilt daily`;
 if(intro)intro.textContent=picks.note||'';
 for(const pick of picks.picks||[]){
  const card=document.createElement('div');card.className='pick';
  const rank=document.createElement('div');rank.className='pick-rank';rank.textContent=String(pick.rank);
  const main=document.createElement('div');main.className='pick-main';
  const head=document.createElement('div');head.className='pick-head';
  const name=document.createElement('span');name.className='stock-name';name.textContent=pick.name;
  const badge=document.createElement('span');badge.className='exch';badge.textContent='NSE';
  const sector=document.createElement('span');sector.className='pick-sector';sector.textContent=pick.sector;
  head.append(name,badge,sector);
  const why=document.createElement('ul');why.className='pick-why';
  for(const reason of pick.why||[]){const item=document.createElement('li');item.textContent=reason;why.append(item)}
  main.append(head,why);
  const side=document.createElement('div');side.className='pick-side';
  const price=document.createElement('div');price.className='pick-price';price.textContent=fmt.format(pick.price);
  const chg=document.createElement('div');chg.className='pick-chg '+(pick.changePct>0?'positive':pick.changePct<0?'negative':'');chg.textContent=pct(pick.changePct||0)+' today';
  side.append(price,chg);
  const bits=[];
  if(pick.factors){
   if(Number.isFinite(pick.factors.forwardPE))bits.push(`Forward P/E ${pick.factors.forwardPE.toFixed(1)}`);
   if(Number.isFinite(pick.factors.growthPct))bits.push(`EPS growth ${pct(pick.factors.growthPct)}`);
   if(Number.isFinite(pick.factors.discountPct))bits.push(`${pick.factors.discountPct.toFixed(0)}% below its 52-week high`);
  }
  if(bits.length){const figs=document.createElement('div');figs.className='pick-figs';figs.textContent=bits.join(' · ');main.append(figs)}
  card.append(rank,main,side);
  root.append(card);
 }
 if(method){
  method.replaceChildren();
  const box=document.createElement('details');box.className='picks-method';
  const caption=document.createElement('summary');caption.textContent='How these five are chosen, and how fresh the numbers are';box.append(caption);
  for(const line of picks.method||[]){const para=document.createElement('p');para.textContent=line;box.append(para)}
  method.append(box);
 }
}
async function loadMarketMovers(){
 if(moversState==='loading')return;
 moversState='loading';moversError='';renderMarketMovers();
 try{
  const response=await fetch('/api/movers',{cache:'no-store'});
  if(!response.ok)throw Error('Market movers HTTP '+response.status);
  marketMovers=await response.json();moversState='done';
 }catch(error){moversError=error.message||'Market data unavailable';moversState='error'}
 renderMarketMovers();
}
async function loadPicks(){
 if(picksState==='loading')return;
 picksState='loading';picksError='';renderPicks();
 try{
  const response=await fetch('/api/picks',{cache:'no-store'});
  if(!response.ok)throw Error('The daily screen is unavailable right now.');
  picks=await response.json();picksState='done';
 }catch(error){picksError=error.message||'The daily screen is unavailable right now.';picksState='error'}
 renderPicks();
}

// ---------- research, action and target ----------
const research={};
let markets=[],researchAt=null,researchState='idle',researchError='';
function researchSymbols(){return [...new Set(holdings.map(h=>h.symbol))]}
async function loadResearch(force){
 const symbols=researchSymbols();
 if(!symbols.length){researchState='idle';return}
 if(!force&&researchState==='loading')return;
 researchState='loading';researchError='';render();
 const next={};
 for(let i=0;i<symbols.length;i+=12){
  try{
   const response=await fetch('/api/research?symbols='+encodeURIComponent(symbols.slice(i,i+12).join(',')),{cache:'no-store'});
   if(!response.ok)throw Error('Research service HTTP '+response.status);
   const data=await response.json();
   for(const stock of data.stocks||[])next[stock.symbol]=stock;
   if(Array.isArray(data.markets)&&data.markets.length)markets=data.markets;
  }catch(error){researchError=error.message||'Research unavailable'}
 }
 for(const key of Object.keys(research))if(!symbols.includes(key))delete research[key];
 Object.assign(research,next);
 researchAt=new Date();researchState='done';render();
}
function researchAge(){
 if(!researchAt)return researchState==='loading'?'loading research…':'no research yet';
 const minutes=Math.round((Date.now()-researchAt.getTime())/60000);
 if(minutes<1)return 'research updated just now';
 if(minutes<60)return `research updated ${minutes} min ago`;
 const hours=Math.round(minutes/60);
 return `research updated ${hours} h ago`;
}
function growthOf(stock){
 const candidates=[stock?.growth?.longRun,stock?.growth?.nextYear,stock?.growth?.earnings,stock?.growth?.revenue];
 for(const value of candidates)if(Number.isFinite(value))return Math.min(0.30,Math.max(0.02,value));
 return 0.10;
}
function targetsOf(stock){
 if(!stock||!stock.ok||!Number.isFinite(stock.price))return null;
 const growth=growthOf(stock);
 const analyst=Number.isFinite(stock.analyst?.mean)&&stock.analyst.mean>0&&(stock.analyst.count||0)>=2;
 const first=analyst?stock.analyst.mean:stock.price*(1+growth);
 const targets={1:first};
 for(let year=2;year<=5;year++)targets[year]=first*Math.pow(1+growth,year-1);
 return {targets,growth,analyst,count:stock.analyst?.count||0,mean:stock.analyst?.mean||null};
}
function pathNow(target,growth,year){return target/Math.pow(1+growth,year)}
function trackOf(price,first,growth){
 const path=pathNow(first,growth,1);
 if(!Number.isFinite(path)||!path)return 'track';
 const ratio=price/path;
 return ratio>=1.05?'ahead':ratio<=0.95?'behind':'track';
}
function trackLabel(kind){return kind==='ahead'?'Ahead':kind==='behind'?'Behind':'On track'}
function actionFor(h){
 const stock=research[h.symbol],quote=quoteOf(h);
 if(!stock||!stock.ok||!quote){
  return {kind:'hold',tag:'Hold',line:`No research has come back for ${baseSymbol(h.symbol)} yet, so there is no call on it today.`,basis:'Research pending.'};
 }
 const price=quote.price,built=targetsOf(stock);
 if(!built)return {kind:'hold',tag:'Hold',line:`No usable research for ${baseSymbol(h.symbol)} right now.`,basis:'Research pending.'};
 const {targets,growth,analyst,count}=built,first=targets[1];
 const upside=(first-price)/price;
 const avg=h.buyPrice;
 const weak=/^(sell|underperform|strong_sell)$/.test(String(stock.analyst?.key||''))||(Number.isFinite(stock.analyst?.score)&&stock.analyst.score>=3.6);
 const basis=[analyst?`${count} analyst${count===1?'':'s'} · mean target ${fmt.format(first)}`:`model target ${fmt.format(first)} (no analyst consensus)`,
  `${pct(upside*100)} to the 1-year target`,
  `growth basis ${pct(growth*100)} a year`,
  Number.isFinite(stock.range?.ma200)?`200-day average ${fmt.format(stock.range.ma200)}`:'',
  stock.fetchedAt?`researched ${new Date(stock.fetchedAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short'})}`:''].filter(Boolean).join(' · ');
 const who=memberName(h.memberId),name=baseSymbol(h.symbol);
 if(upside<=0.02||weak){
  return {kind:'exit',tag:'Exit',line:`${who}'s holding in ${name} is ${pct((price-avg)/avg*100)} against the buy price and sits ${pct(upside*100)} from its 1-year target${weak?', with the analyst view negative':''}. Over a two-year view, exiting is the better call.`,basis};
 }
 if(upside>=0.10&&price<avg){
  const targetAvg=Math.max(price*1.02,Math.min(avg*0.98,first/1.15));
  const amount=h.quantity*(targetAvg-avg)/(1-targetAvg/price);
  const shares=amount/price;
  return {kind:'average',tag:'Average',line:`${who}'s holding in ${name} needs averaging here, at around ${fmt.format(price)}, so that your long-term target is met. Add about ${fmt.format(amount)} (${shares.toFixed(shares<1?2:0)} shares at ${fmt.format(price)}) to bring the average from ${fmt.format(avg)} to ${fmt.format(targetAvg)}.`,basis,amount};
 }
 if(price>first*1.05){
  return {kind:'trim',tag:'Trim',line:`${who}'s holding in ${name} is trading above its 1-year target. Book part of the profit and keep the rest for the long-term target.`,basis};
 }
 return {kind:'hold',tag:'Hold',line:`${who}'s holding in ${name} is above your buy price and still ${pct(upside*100)} below its 1-year target. Hold it, no money needed today.`,basis};
}
function renderMarkets(){
 const root=$('marketStrip');if(!root)return;root.replaceChildren();
 for(const item of markets){
  if(!item||!item.ok)continue;
  const chip=document.createElement('div');chip.className='market-chip';
  const label=document.createElement('b');label.textContent=item.label;
  const price=document.createElement('span');price.textContent=fmt.format(item.price);
  const change=document.createElement('span');change.className=item.changePct>0?'positive':item.changePct<0?'negative':'';change.textContent=pct(item.changePct);
  chip.append(label,price,change);root.append(chip);
 }
}
function renderWeights(){
 const total=holdings.reduce((sum,h)=>sum+(quoteOf(h)?h.quantity*quoteOf(h).price:0),0);
 const byStock=new Map(),byPerson=new Map();
 for(const h of holdings){
  const q=quoteOf(h);if(!q)continue;
  const value=h.quantity*q.price;
  const s=byStock.get(h.symbol)||{name:(q.name||h.name||baseSymbol(h.symbol)),value:0,people:new Set()};
  s.value+=value;s.people.add(memberName(h.memberId));byStock.set(h.symbol,s);
  byPerson.set(h.memberId,(byPerson.get(h.memberId)||0)+value);
 }
 const paint=(root,rows)=>{
  if(!root)return;root.replaceChildren();
  if(!rows.length){root.textContent='Nothing priced yet.';return}
  for(const row of rows){
   const line=document.createElement('div');line.className='wrow';
   const left=document.createElement('div');
   const name=document.createElement('div');name.textContent=row.label;
   const sub=document.createElement('div');sub.className='stock-sub';sub.textContent=row.sub||'';
   const bar=document.createElement('div');bar.className='wbar';
   const fill=document.createElement('i');fill.style.width=Math.max(1,Math.min(100,row.share*100))+'%';
   bar.append(fill);
   left.append(name,sub,bar);
   const pctCell=document.createElement('div');pctCell.className='num';pctCell.textContent=(row.share*100).toFixed(1)+'%';
   line.append(left,pctCell);root.append(line);
  }
 };
 paint($('weightStocks'),[...byStock.entries()].map(([symbol,s])=>({label:s.name,sub:baseSymbol(symbol)+' · '+[...s.people].join(', '),share:total?s.value/total:0})).sort((a,b)=>b.share-a.share).slice(0,12));
 paint($('weightPeople'),[...byPerson.entries()].map(([id,value])=>({label:memberName(id),sub:fmt.format(value),share:total?value/total:0})).sort((a,b)=>b.share-a.share));
}
function renderAction(){
 renderMarkets();renderWeights();
 const list=$('actionList');if(!list)return;list.replaceChildren();
 const calls=holdings.map(h=>({h,action:actionFor(h)}));
 const review=calls.filter(c=>c.action.kind!=='hold');
 const order={exit:0,average:1,trim:2,hold:3};
 calls.sort((a,b)=>(order[a.action.kind]-order[b.action.kind])||(a.h.symbol<b.h.symbol?-1:1));
 for(const {h,action} of calls){
  const row=document.createElement('div');row.className='act';
  const head=document.createElement('div');head.className='act-head';
  const who=document.createElement('div');who.className='act-who';
  who.textContent=(quoteOf(h)?.name)||h.name||baseSymbol(h.symbol);
  const sub=document.createElement('span');sub.textContent=memberName(h.memberId)+' · '+exchangeOf(h)+' · '+h.quantity+' @ '+fmt.format(h.buyPrice);
  who.append(sub);
  const tag=document.createElement('span');tag.className='act-tag '+action.kind;tag.textContent=action.tag;
  head.append(who,tag);
  const line=document.createElement('p');line.className='act-line';line.textContent=action.line;
  const basis=document.createElement('p');basis.className='act-basis';basis.textContent=action.basis;
  row.append(head,line,basis);list.append(row);
 }
 const scripts=researchSymbols().length;
 $('actionScripts').textContent=String(scripts);
 $('actionScriptsNote').textContent=`Across ${members.length} ${members.length===1?'person':'people'}`;
 const t=totals(holdings);
 $('actionInvested').textContent=fmt.format(t.invested);
 $('actionInvestedNote').textContent=lakh(t.invested)+' at average buy price';
 $('actionValue').textContent=t.priced?fmt.format(t.current):'—';
 $('actionValueNote').textContent=t.priced?lakh(t.current)+' right now':'Waiting for prices';
 $('actionCount').textContent=String(review.length);
 $('actionCountNote').textContent=review.length?'Averaging, trimming or exit calls':'Nothing to change today';
 $('actionNote').textContent=researchError?('Research unavailable: '+researchError):researchAge();
}
function renderTarget(){
 const body=$('targetBody');if(!body)return;body.replaceChildren();
 const note=$('targetNote');
 if(note)note.textContent=researchError?('Research unavailable: '+researchError):researchAge();
 if(!holdings.length){body.textContent='Add a holding to see its target.';return}
 const head=document.createElement('div');head.className='thead';
 for(const [text,cls] of [['Stock',''],['Qty',''],['Avg buy',''],['Price',''],['P&L',''],['P&L %',''],['1 year',''],['2 year',''],['3 year',''],['4 year',''],['5 year',''],['Trend','']]){
  const s=document.createElement('span');s.textContent=text;if(cls)s.className=cls;head.append(s);
 }
 body.append(head);
 for(const h of holdings){
  const q=quoteOf(h),stock=research[h.symbol],built=targetsOf(stock);
  const row=document.createElement('div');row.className='trow';
  const name=document.createElement('div');name.className='t-stock';
  const title=document.createElement('span');title.className='stock-name';title.textContent=(q?.name)||h.name||baseSymbol(h.symbol);
  const sub=document.createElement('span');sub.className='stock-sub';
  const badge=document.createElement('span');badge.className='exch';badge.textContent=exchangeOf(h);
  sub.append(badge,document.createTextNode(baseSymbol(h.symbol)+' · '+memberName(h.memberId)));
  name.append(title,sub);
  row.append(name);
  const price=q?q.price:null;
  const pnl=q?(q.price-h.buyPrice)*h.quantity:null;
  const pnlPct=q?((q.price-h.buyPrice)/h.buyPrice*100):null;
  const add=(text,label,cls)=>{
   const span=document.createElement('span');span.className='tcell '+(cls||'');span.dataset.label=label;span.textContent=text;row.append(span);return span;
  };
  add(String(h.quantity),'Qty');
  add(fmt.format(h.buyPrice),'Avg buy');
  add(price?fmt.format(price):'—','Price');
  add(pnl===null?'—':money(pnl),'P&L',pnl>0?'positive':pnl<0?'negative':'');
  add(pnlPct===null?'—':pct(pnlPct),'P&L %',pnlPct>0?'positive':pnlPct<0?'negative':'');
  if(built&&price){
   for(let year=1;year<=5;year++){
    const target=built.targets[year];
    const upside=(target-price)/price*100;
    add(fmt.format(target),year+' year',upside>0?'positive':'negative');
   }
   const kind=trackOf(price,built.targets[1],built.growth);
   const state=document.createElement('span');
   state.className='t-state';
   const tag=document.createElement('span');tag.className='tstate '+kind;tag.textContent=trackLabel(kind);
   state.append(tag);
   const basis=document.createElement('span');basis.className='stock-sub';basis.style.marginTop='3px';
   basis.textContent=built.analyst?`${built.count} analysts`:`model · ${pct(built.growth*100)}/yr`;
   state.append(basis);
   row.append(state);
  }else{
   for(let year=1;year<=5;year++)add('—',year+' year');
   const state=document.createElement('span');state.className='t-state';
   const tag=document.createElement('span');tag.className='tstate track';tag.textContent='No data';
   state.append(tag);row.append(state);
  }
  body.append(row);
 }
}

function render(){
 if(!user){showPage('overview');return}
 const route=currentRoute();
 showPage(route.name);
 paintCards('',holdings);
 renderPeople();
 renderChartFilters();
 drawValueChart();
 renderMovers();
 renderMarketMovers();
 renderPicks();
 renderHoldings();
 renderSectors();
 renderAction();
 renderTarget();
 renderSalesInto('saleRows','realizedTotal',sales);
 if(route.name==='person')renderPerson(route);
}

// ---------- dialogs ----------
function fillPersonSelect(selected){
 const select=$('holdingPerson');if(!select)return;
 select.replaceChildren();
 for(const m of members){const option=document.createElement('option');option.value=m.id;option.textContent=m.name;select.append(option)}
 if(selected&&members.some(m=>m.id===selected))select.value=selected;
}
function chooseStock(stock){selectedStock=stock;$('stockSearch').value=stock.name;$('selectedStock').hidden=false;$('selectedStock').textContent=`Selected: ${stock.name} · ${stock.exchange||(/\\.BO$/i.test(stock.symbol)?'BSE':'NSE')} · ${stock.symbol}`;$('stockResults').replaceChildren();$('formError').textContent=''}
async function searchStock(query,seq){
 const results=$('stockResults');results.replaceChildren();if(query.trim().length<2)return;
 results.textContent='Searching NSE stocks…';
 try{const response=await fetch('/api/search?q='+encodeURIComponent(query.trim()));const data=await response.json();if(seq!==searchSeq)return;if(!response.ok)throw Error(data.error||'Search unavailable');results.replaceChildren();if(!data.results?.length){results.textContent='No matching NSE stocks. Try a company name or ticker.';return}
  for(const stock of data.results){const option=document.createElement('button');option.type='button';option.className='stock-option';option.setAttribute('role','option');const title=document.createElement('strong');title.textContent=stock.name;const ticker=document.createElement('span');ticker.textContent=(stock.exchange||(/\\.BO$/i.test(stock.symbol)?'BSE':'NSE'))+' · '+stock.symbol;option.append(title,ticker);option.onclick=()=>chooseStock(stock);results.append(option)}
 }catch(e){if(seq===searchSeq)results.textContent=explain(e)}
}
$('stockSearch').oninput=()=>{selectedStock=null;$('selectedStock').hidden=true;const seq=++searchSeq;clearTimeout(searchTimer);searchTimer=setTimeout(()=>searchStock($('stockSearch').value,seq),300)};
function open(i=null,memberId=null){
 if(!members.length){pendingHoldingAfterPerson=true;openPerson(null);return}
 editing=i;selectedStock=null;searchSeq++;clearTimeout(searchTimer);
 $('form').reset();$('stockResults').replaceChildren();$('selectedStock').hidden=true;$('formError').textContent='';
 const route=currentRoute();
 const preferred=memberId||(i!==null?holdings[i].memberId:(route.name==='person'?route.id:(members[0]&&members[0].id)));
 fillPersonSelect(preferred);
 $('formTitle').textContent=i===null?'Add holding':'Edit holding';
 $('save').textContent=i===null?'Save holding':'Save changes';
 if(i!==null){const h=holdings[i];$('stockSearch').value=h.symbol;$('quantity').value=h.quantity;$('buyPrice').value=h.buyPrice;
  if(/\.(NS|BO)$/.test(h.symbol))chooseStock({symbol:h.symbol,name:quotes[h.symbol]?.name||h.name||h.symbol,exchange:exchangeOf(h)});
  else $('stockResults').textContent='This saved ticker has no valid quote. Search and select the correct stock.'}
 $('editor').showModal();$('stockSearch').focus();
}
$('addTop').onclick=()=>open();
$('addTop2').onclick=()=>open();
$('personAddHolding').onclick=()=>{const route=currentRoute();open(null,route.name==='person'?route.id:null)};
$('close').onclick=$('cancel').onclick=()=>$('editor').close();
$('form').onsubmit=async e=>{
 e.preventDefault();if(!user)return;
 const symbol=selectedStock?.symbol,quantity=Number($('quantity').value),buyPrice=Number($('buyPrice').value);
 const memberId=$('holdingPerson').value;
 if(!memberId){$('formError').textContent='Choose which person this holding belongs to.';return}
 if(!symbol||!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(buyPrice)||buyPrice<=0){$('formError').textContent='Select an NSE stock and enter quantity and buy price.';return}
 if(holdings.some((h,j)=>h.symbol===symbol&&j!==editing&&h.memberId===memberId)){$('formError').textContent='That stock is already in this person\'s holdings. Edit the existing entry instead.';return}
 $('save').disabled=true;
 try{const response=await fetch('/api/quote?symbols='+encodeURIComponent(symbol),{cache:'no-store'});const data=await response.json();if(!response.ok||data.quotes?.[0]?.error||!Number.isFinite(data.quotes?.[0]?.price))throw Error('No current NSE price for this stock. Choose another result or try again.')}
 catch(error){$('save').disabled=false;$('formError').textContent=explain(error);return}
 const body=editing===null?{action:'add',memberId,symbol,name:selectedStock?.name||'',quantity,buyPrice}:{action:'edit',id:holdings[editing].id,quantity,buyPrice};
 try{await api('/api/app',{method:'POST',body:JSON.stringify(body)})}
 catch(error){$('save').disabled=false;$('formError').textContent=explain(error);return}
 $('save').disabled=false;$('editor').close();await loadHoldings();
};
function openSell(i){
 sellIndex=i;const h=holdings[i];
 $('sellForm').reset();$('sellError').textContent='';
 $('sellStock').textContent=`${memberName(h.memberId)} · ${h.symbol} · Available: ${h.quantity} shares · Buy price: ${fmt.format(h.buyPrice)}`;
 $('sellQty').max=String(h.quantity);$('sellDialog').showModal();$('sellQty').focus();
}
$('closeSell').onclick=$('cancelSell').onclick=()=>$('sellDialog').close();
$('sellForm').onsubmit=async event=>{
 event.preventDefault();
 const h=holdings[sellIndex];if(!h||!user)return;
 const quantity=Number($('sellQty').value),price=Number($('sellPrice').value);
 if(!Number.isFinite(quantity)||quantity<=0||quantity>h.quantity||!Number.isFinite(price)||price<=0){$('sellError').textContent='Enter a valid quantity within your holding and a sell price.';return}
 if(!confirm(`Record sale of ${quantity} ${h.symbol} at ${fmt.format(price)} each?`))return;
 $('confirmSell').disabled=true;
 try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'sell',id:h.id,quantity,price})})}
 catch(error){$('confirmSell').disabled=false;$('sellError').textContent=explain(error);return}
 $('confirmSell').disabled=false;$('sellDialog').close();await loadHoldings();
};
let editingPerson=null;
function openPerson(member){
 editingPerson=member||null;
 $('personForm').reset();$('personError').textContent='';
 $('personDialogTitle').textContent=member?'Rename person':'Add person';
 $('personSave').textContent=member?'Save name':'Add person';
 $('personName').value=member?member.name:'';
 $('personDialog').showModal();
 $('personName').focus();
}
function openNewGroup(){
 $('newGroupForm').reset();$('newGroupError').textContent='';
 $('newGroupDialog').showModal();$('newGroupName').focus();
}
$('addGroupBtn').onclick=openNewGroup;
$('newGroupClose').onclick=$('newGroupCancel').onclick=()=>$('newGroupDialog').close();
$('newGroupForm').onsubmit=async event=>{
 event.preventDefault();
 const name=$('newGroupName').value.trim();
 if(!name){$('newGroupError').textContent='Enter a name.';return}
 $('newGroupSave').disabled=true;
 try{
  const result=await api('/api/app',{method:'POST',body:JSON.stringify({action:'addGroup',name})});
  if(result&&result.createdGroupId){currentGroupId=result.createdGroupId;saveGroup(currentGroupId)}
  $('newGroupDialog').close();await loadHoldings();fillGroupSwitch();
 }catch(error){$('newGroupError').textContent=explain(error)}
 finally{$('newGroupSave').disabled=false}
};
$('addPerson').onclick=()=>openPerson(null);
$('personRename').onclick=()=>{const route=currentRoute();if(route.name!=='person')return;const member=members.find(m=>m.id===route.id);if(member)openPerson(member)};
$('personDelete').onclick=async()=>{
 const route=currentRoute();if(route.name!=='person')return;
 const member=members.find(m=>m.id===route.id);if(!member)return;
 if(members.length<2){alert('Keep at least one person in the portfolio.');return}
 const rows=holdings.filter(h=>h.memberId===member.id).length,sold=sales.filter(x=>x.memberId===member.id).length;
 if(!confirm(`Delete ${member.name} with ${rows} holding(s) and ${sold} sale(s)? This cannot be undone.`))return;
 try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'deleteMember',memberId:member.id})})}catch(error){alert(explain(error));return}
 navigate('/people',true);await loadHoldings();
};
$('personClose').onclick=$('personCancel').onclick=()=>$('personDialog').close();
$('personForm').onsubmit=async event=>{
 event.preventDefault();
 const name=$('personName').value.trim();
 if(!name){$('personError').textContent='Enter a name.';return}
 $('personSave').disabled=true;
 try{
  const body=editingPerson?{action:'renameMember',memberId:editingPerson.id,name}:{action:'addMember',name,groupId:currentGroupId};
  await api('/api/app',{method:'POST',body:JSON.stringify(body)});
  $('personDialog').close();await loadHoldings();
  if(pendingHoldingAfterPerson){pendingHoldingAfterPerson=false;open()}
 }catch(error){$('personError').textContent=explain(error)}
 finally{$('personSave').disabled=false}
};

// ---------- export ----------
function exportPortfolio(){
 if(!user)return;
 const r2=n=>Math.round(n*100)/100;
 if(typeof XLSX==='undefined'){alert('Export library could not be loaded.');return}
 const wb=XLSX.utils.book_new();
 const hrows=[['Stock','Person','Exchange','Symbol','Qty','Buy price','Current price','Invested','Current value','P&L','P&L %']];
 for(const h of holdings){
  const q=quotes[h.symbol],valid=q&&Number.isFinite(q.price);
  hrows.push([q&&q.name?q.name:(h.name||h.symbol),memberName(h.memberId),exchangeOf(h),h.symbol,h.quantity,h.buyPrice,
   valid?q.price:null,r2(h.quantity*h.buyPrice),valid?r2(h.quantity*q.price):null,
   valid?r2((q.price-h.buyPrice)*h.quantity):null,valid?pct((q.price-h.buyPrice)/h.buyPrice*100):null]);
 }
 const hws=XLSX.utils.aoa_to_sheet(hrows);
 hws['!cols']=[{wch:28},{wch:16},{wch:10},{wch:16},{wch:10},{wch:12},{wch:12},{wch:14},{wch:14},{wch:12},{wch:10}];
 XLSX.utils.book_append_sheet(wb,hws,'Holdings');
 const srows=[['Person','Symbol','Qty','Buy price','Sell price','Sold on','Realized P&L']];
 let realized=0;
 for(const sl of sales){
  const pnl=r2((Number(sl.sell_price)-Number(sl.buy_price))*Number(sl.quantity));
  realized+=pnl;
  srows.push([memberName(sl.memberId),sl.symbol,Number(sl.quantity),Number(sl.buy_price),Number(sl.sell_price),
   new Date(sl.sold_at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'}),pnl]);
 }
 srows.push([]);srows.push(['Total realized P&L','','','','','',r2(realized)]);
 const sws=XLSX.utils.aoa_to_sheet(srows);
 sws['!cols']=[{wch:16},{wch:16},{wch:10},{wch:12},{wch:12},{wch:14},{wch:14}];
 XLSX.utils.book_append_sheet(wb,sws,'Sales');
 XLSX.writeFile(wb,'portfolio-'+new Date().toISOString().slice(0,10)+'.xlsx');
}
$('exportBtn').onclick=exportPortfolio;
$('exportBtn2').onclick=exportPortfolio;

// ---------- prices ----------
async function refresh(){
 if(loading||!user||!holdings.length)return;
 loading=true;render();
 const symbols=[...new Set(holdings.map(h=>h.symbol))];
 const next={...quotes};const errors=[];
 for(let i=0;i<symbols.length;i+=25){
  try{
   const response=await fetch('/api/quote?symbols='+encodeURIComponent(symbols.slice(i,i+25).join(',')),{cache:'no-store'});
   if(!response.ok)throw Error(`Price service HTTP ${response.status}`);
   const data=await response.json();
   for(const q of data.quotes||[]){if(q.error){errors.push(`${q.symbol}: ${q.error}`);delete next[q.symbol]}else next[q.symbol]=q}
  }catch(e){errors.push(e.message);for(const s of symbols.slice(i,i+25))delete next[s]}
 }
 quotes=next;lastUpdate=new Date();loading=false;render();recordSnapshot();
 if(errors.length){$('status').textContent=`Prices unavailable: ${errors[0]}`;$('dot').className='dot bad'}
}
async function loadSectors(){
 const symbols=[...new Set(holdings.map(h=>h.symbol).filter(s=>/\.(NS|BO)$/.test(s)))];
 const epoch=authEpoch;const next={};
 if(!symbols.length){sectors={};renderSectors();return}
 for(let i=0;i<symbols.length;i+=25){
  try{const response=await fetch('/api/sector?symbols='+encodeURIComponent(symbols.slice(i,i+25).join(',')));if(!response.ok)throw Error('Sector lookup unavailable');const data=await response.json();for(const x of data.results||[])next[x.symbol]=x.sector||'Unclassified'}
  catch{for(const symbol of symbols.slice(i,i+25))next[symbol]='Unclassified'}
 }
 if(epoch===authEpoch){sectors=next;renderSectors()}
}
function istParts(date=new Date()){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value]));
 return {weekday:p.weekday,minute:Number(p.hour)*60+Number(p.minute),day:`${p.year}-${p.month}-${p.day}`};
}
function marketOpen(){const p=istParts();return !['Sat','Sun'].includes(p.weekday)&&p.minute>=555&&p.minute<930}
async function recordSnapshot(){
 if(!user||!marketOpen()||!holdings.length||Object.keys(quotes).length!==new Set(holdings.map(h=>h.symbol)).size||snapshotError)return;
 const epoch=authEpoch,p=istParts(),latest=holdings.map(h=>quotes[h.symbol]);
 if(latest.some(q=>!q||!Number.isFinite(q.price)||!q.asOf||q.stale))return;
 const day=istParts(new Date(latest[0].asOf)).day;
 if(day!==p.day||latest.some(q=>istParts(new Date(q.asOf)).day!==day)||epoch!==authEpoch)return;
 const value=holdings.reduce((sum,h)=>sum+h.quantity*quotes[h.symbol].price,0);
 const invested=holdings.reduce((sum,h)=>sum+h.quantity*h.buyPrice,0);
 if(snapshots.some(x=>x.market_day===day))return;
 try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'snapshot',day,value,invested,groupId:currentGroupId})});if(epoch===authEpoch){snapshots.push({market_day:day,value,invested,groupId:currentGroupId});drawValueChart()}}catch{}
}


// ---------- broker file import ----------
let importState=null;
function parseDelimited(text){
 const rows=[];let row=[],field='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){
   if(c==='"'){if(text[i+1]==='"'){field+='"';i++}else quoted=false}
   else field+=c;
  }else if(c==='"')quoted=true;
  else if(c===','){row.push(field);field=''}
  else if(c==='\n'){row.push(field);rows.push(row);row=[];field=''}
  else if(c!=='\r')field+=c;
 }
 if(field.length||row.length){row.push(field);rows.push(row)}
 return rows.filter(r=>r.some(x=>String(x).trim()!==''));
}
function normHeader(v){return String(v||'').toLowerCase().replace(/[^a-z0-9]/g,'')}
const SYMBOL_NAMES=['symbol','symbols','scrip','scripname','scriptname','instrument','instrumentname','stock','stockname','tradingsymbol','companyname','company','securityname','nameofsecurity','nsecode','scripcode'];
const QUANTITY_BLOCK=/(unpaid|pending|cusa|pledge|freeze|lockin|lockin|margin|poa|short|t1|t2|t0)/;
const PRICE_BLOCK=/(ltp|current|market|close|value|amount|invested|pnl|change|high|low|prev|day)/;
function detectColumns(header){
 const cells=header.map(normHeader);
 let symbol=-1;
 for(const name of SYMBOL_NAMES){symbol=cells.indexOf(name);if(symbol>=0)break}
 if(symbol<0)symbol=cells.findIndex(cell=>cell&&SYMBOL_NAMES.some(name=>cell.includes(name)));
 const isin=cells.findIndex(cell=>cell==='isin'||cell==='isinnumber'||cell==='isincode');
 if(symbol<0&&isin>=0)symbol=isin;
 return {symbol,quantity:rankQuantity(cells),price:rankPrice(cells),exchange:findExchange(header),isin};
}
// Several quantity columns are common; settled beats unpaid/pending/pledged.
function rankQuantity(cells){
 const scored=[];
 cells.forEach((cell,index)=>{
  if(!cell)return;
  let score=-1;
  if(cell==='qty'||cell==='quantity')score=100;
  else if(/^(totalqty|totalquantity)$/.test(cell))score=95;
  else if(/^(freeqty|freequantity|freeqtyqty|holdingqty|holdqty|netqty|netquantity|balanceqty|balancequantity|qtyavailable|availableqty|settledqty|paidqty|payinqty|qtyheld|quantityheld|units)$/.test(cell))score=88;
  else if(/qty|quantity/.test(cell))score=60;
  if(score<0)return;
  if(QUANTITY_BLOCK.test(cell))score-=1000;
  scored.push({index,score});
 });
 scored.sort((a,b)=>b.score-a.score);
 return scored.length?scored[0].index:-1;
}
// Average cost only: never a live price, a market value or a market cap.
function rankPrice(cells){
 const scored=[];
 cells.forEach((cell,index)=>{
  if(!cell||PRICE_BLOCK.test(cell))return;
  let score=-1;
  if(/(avg|average).*(price|cost|rate)/.test(cell)||/(price|cost|rate).*(avg|average)/.test(cell))score=100;
  else if(/(purchase|buy|trading).*(price|cost|rate)/.test(cell))score=80;
  else if(/^(rate|price)$/.test(cell))score=60;
  if(score>0)scored.push({index,score});
 });
 scored.sort((a,b)=>b.score-a.score);
 return scored.length?scored[0].index:-1;
}
// Only a real exchange column counts: word boundaries, so "Unsettled Quantity"
// does not look like an NSE column.
function findExchange(header){
 return header.findIndex(cell=>{
  const text=String(cell||'').toLowerCase();
  return /\bexchange\b/.test(text)||/\bnse\b/.test(text)||/\bbse\b/.test(text)||/exch\.?\s*name/.test(text);
 });
}
function scoreColumns(columns){return ['symbol','quantity','price'].filter(key=>columns[key]>=0).length}
function guessHeaderRow(rows){
 let best=0,bestScore=-1;
 const limit=Math.min(rows.length-1,15);
 for(let i=0;i<limit;i++){
  const filled=rows[i].filter(cell=>String(cell).trim()!=='').length;
  const numbers=rows[i+1].filter(cell=>String(cell).trim()!==''&&Number.isFinite(parseNumber(cell))).length;
  if(filled>=3&&numbers>=1&&filled*2+numbers>bestScore){bestScore=filled*2+numbers;best=i}
 }
 return bestScore<0?0:best;
}
function findHeaderRow(rows){
 let best={index:-1,score:0,columns:{symbol:-1,quantity:-1,price:-1,exchange:-1}};
 const limit=Math.min(rows.length,30);
 for(let i=0;i<limit;i++){
  const columns=detectColumns(rows[i]);
  const score=scoreColumns(columns);
  if(score>best.score)best={index:i,score,columns};
 }
 if(best.score===0)return {index:guessHeaderRow(rows),score:0,columns:best.columns};
 return best;
}
function brokerName(header){
 const cells=header.map(normHeader);
 if(cells.some(h=>h.includes('instrument')))return 'Zerodha';
 if(cells.some(h=>h.includes('average')||h.includes('avg')))return 'Angel One';
 return 'Broker';
}
function cleanSymbol(value){
 let symbol=String(value||'').toUpperCase().trim().split(/\s+/)[0];
 symbol=symbol.replace(/-(EQ|BE|BZ|SM|IL)$/,'').replace(/\.(NS|NSE|BO|BSE)$/,'').replace(/[^A-Z0-9&-]/g,'');
 return symbol?symbol+'.NS':'';
}
function parseNumber(value){
 const text=String(value==null?'':value).replace(/[^0-9.\-]/g,'');
 if(!text||text==='-'||text==='.')return NaN;
 return Number(text);
}
function buildRows(rows,headerIndex,columns){
 const mapped=[];
 const exchangeColumn=columns.exchange;
 for(const row of rows.slice(headerIndex+1)){
  const raw=String(row[columns.symbol]==null?'':row[columns.symbol]).trim();
  if(!raw||/^(total|grandtotal|summary|holdings|portfolio)$/i.test(raw.replace(/\s+/g,'')))continue;
  const quantity=parseNumber(row[columns.quantity]);
  const price=parseNumber(row[columns.price]);
  if(!Number.isFinite(quantity)||!Number.isFinite(price)||quantity<=0||price<=0)continue;
  let symbol=cleanSymbol(raw);
  if(!symbol)continue;
  let exchange='';
  if(exchangeColumn>=0){
   exchange=String(row[exchangeColumn]==null?'':row[exchangeColumn]).trim().toUpperCase();
   if(exchange&&!/NSE|BSE|NATIONAL|BOMBAY|BOTH/.test(exchange))continue;
  }
  const onBse=/BSE|BOMBAY/.test(exchange)&&!/NSE|NATIONAL|BOTH/.test(exchange);
  if(onBse)symbol=symbol.replace(/\.NS$/,'.BO');
  let isin='';
  if(columns.isin>=0)isin=String(row[columns.isin]==null?'':row[columns.isin]).trim().toUpperCase();
  mapped.push({symbol,rawSymbol:raw,quantity,buyPrice:price,exchange:exchange||'NSE',isin});
 }
 return mapped;
}
function headerLabels(header){
 return header.map((cell,index)=>{
  const text=String(cell==null?'':cell).trim();
  return text||('Column '+(index+1));
 });
}
// Returns either {rows, broker, mapping} or {error, headers, headerIndex, columns} so the
// dialog can offer a manual mapping instead of failing.
function mapBrokerRows(rows,forced){
 if(rows.length<2)return {error:'This file looks empty.'};
 let headerIndex=0,columns;
 if(forced){
  headerIndex=Number(forced.headerIndex)||0;
  columns={symbol:Number(forced.symbol),quantity:Number(forced.quantity),price:Number(forced.price),exchange:forced.exchange===undefined?-1:Number(forced.exchange)};
 }else{
  const best=findHeaderRow(rows);
  headerIndex=best.index<0?0:best.index;
  columns=best.columns;
 }
 const labels=headerLabels(rows[headerIndex]||[]);
 const missing=[];
 if(columns.symbol<0)missing.push('symbol');
 if(columns.quantity<0)missing.push('quantity');
 if(columns.price<0)missing.push('average price');
 if(missing.length){
  return {error:`Could not find the ${missing.join(' and ')} column${missing.length===1?'':'s'} in this file. Pick the columns below.`,headers:labels,headerIndex,columns};
 }
 const mapped=buildRows(rows,headerIndex,columns);
 if(!mapped.length){
  return {error:`Using symbol "${labels[columns.symbol]}", quantity "${labels[columns.quantity]}" and average price "${labels[columns.price]}" no rows had a quantity and an average price. Pick different columns below.`,headers:labels,headerIndex,columns};
 }
 return {rows:mapped,columns,broker:brokerName(rows[headerIndex]||[]),mapping:{symbol:labels[columns.symbol],quantity:labels[columns.quantity],price:labels[columns.price],exchange:columns.exchange>=0?labels[columns.exchange]:''},headerIndex};
}
// A broker file often carries the company name instead of the ticker. Look the
// name up on the same NSE search the app uses and keep the row if a quote exists.
const NAME_NOISE=/\b(ltd|limited|pvt|private|india|corp|corporation|company|co|inc|plc|industries|enterprises|solutions|services|holdings|the)\b/gi;
async function searchNseSymbol(query){
 try{
  const response=await fetch('/api/search?q='+encodeURIComponent(query),{signal:AbortSignal.timeout(12000)});
  if(!response.ok)return '';
  const data=await response.json();
  const hit=(data.results||[]).find(result=>/\.NS$/.test(result.symbol||''));
  return hit?hit.symbol:'';
 }catch{return ''}
}
async function resolveByName(row){
 const raw=String(row.rawSymbol||'').trim();
 const cleaned=raw.replace(NAME_NOISE,' ').replace(/\s+/g,' ').trim();
 const first=cleaned.split(' ')[0];
 const tries=[raw,cleaned,first].filter((value,index,list)=>value&&list.indexOf(value)===index);
 for(const query of tries){
  const hit=await searchNseSymbol(query);
  if(hit)return hit;
 }
 return '';
}
async function validateImportRows(rows){
 const symbols=[...new Set(rows.map(r=>r.symbol))];
 const ok=new Set(),bad=new Map();
 for(let i=0;i<symbols.length;i+=25){
  const chunk=symbols.slice(i,i+25);
  try{
   const response=await fetch('/api/quote?symbols='+encodeURIComponent(chunk.join(',')),{cache:'no-store',signal:AbortSignal.timeout(15000)});
   const data=await response.json();
   for(const q of data.quotes||[]){if(q.error||!Number.isFinite(q.price))bad.set(q.symbol,q.error||'No NSE price');else ok.add(q.symbol)}
   for(const symbol of chunk)if(!ok.has(symbol)&&!bad.has(symbol))bad.set(symbol,'No NSE price');
  }catch{for(const symbol of chunk)bad.set(symbol,'Could not check the price')}
 }
 // Rows that did not resolve as tickers get one attempt through the name search.
 let attempts=0;
 for(const row of rows){
  if(ok.has(row.symbol)||attempts>=25)continue;
  if(!/[A-Z]/.test(row.rawSymbol)||row.rawSymbol.length<4)continue;
  attempts+=1;
  const found=await resolveByName(row);
  if(!found||found===row.symbol)continue;
  try{
   const response=await fetch('/api/quote?symbols='+encodeURIComponent(found),{cache:'no-store'});
   const data=await response.json();
   const quote=(data.quotes||[])[0];
   if(quote&&!quote.error&&Number.isFinite(quote.price)){
    bad.delete(row.symbol);
    row.symbol=found;
    row.matchedByName=true;
    ok.add(found);
   }
  }catch{}
 }
 return {ok,bad};
}
function openImport(memberId){
 if(!members.length){pendingHoldingAfterPerson=true;openPerson(null);return}
 importState=null;
 $('importForm').reset();$('importError').textContent='';$('importList').replaceChildren();
 $('importPreview').textContent='Choose the file you downloaded from your broker.';
 $('importSave').disabled=true;
 const select=$('importPerson');select.replaceChildren();
 for(const m of members){const option=document.createElement('option');option.value=m.id;option.textContent=m.name;select.append(option)}
 const route=currentRoute();
 const preferred=memberId||(route.name==='person'?route.id:(members[0]&&members[0].id));
 if(preferred&&members.some(m=>m.id===preferred))select.value=preferred;
 $('importDialog').showModal();
}
$('importBtn').onclick=()=>openImport(null);
$('importPersonBtn').onclick=()=>openImport(currentRoute().id);
$('importClose').onclick=$('importCancel').onclick=()=>{importFile=null;importState=null;$('importPassword').value='';$('importPasswordField').hidden=true;$('importDialog').close()};
$('importPerson').onchange=()=>{if(importState)renderImportPreview()};
let importFile=null;
function bytesToBase64(buffer){
 const bytes=new Uint8Array(buffer);let binary='';
 for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
 return btoa(binary);
}
function base64ToBytes(value){
 const binary=atob(String(value||''));const bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 return bytes;
}
let importSheetRows=null;
let importHeaderIndex=0;
let importColumns=null;
async function applyIsins(rows){
 const codes=[...new Set(rows.map(row=>row.isin).filter(code=>/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(code||'')))];
 if(!codes.length)return;
 try{
  const response=await fetch('/api/isin?isins='+encodeURIComponent(codes.join(',')),{signal:AbortSignal.timeout(15000)});
  if(!response.ok)return;
  const data=await response.json();
  const map=data.symbols||{};
  for(const row of rows){
   const symbol=map[row.isin];
   if(symbol){row.symbol=symbol;row.fromIsin=true}
  }
 }catch{}
}
async function finishMapping(mapped){
 $('importMapping').hidden=true;
 await applyIsins(mapped.rows);
 importColumns=mapped.columns||null;
 importHeaderIndex=mapped.headerIndex===undefined?importHeaderIndex:mapped.headerIndex;
 $('importChangeColumns').hidden=false;
 const checked=await validateImportRows(mapped.rows);
 importState={rows:mapped.rows,broker:mapped.broker,ok:checked.ok,bad:checked.bad,mapping:mapped.mapping};
 renderImportPreview();
}
// Picks the column that holds numbers in the rows below the header.
function guessNumberColumn(rows,headerIndex,exclude){
 const width=(rows[headerIndex]||[]).length;
 const counts=new Array(width).fill(0);
 for(const row of rows.slice(headerIndex+1,headerIndex+41)){
  for(let i=0;i<width;i++){const value=row[i];if(value!==''&&value!=null&&Number.isFinite(parseNumber(value)))counts[i]+=1}
 }
 let best=-1,bestCount=0;
 counts.forEach((count,index)=>{if(!exclude.includes(index)&&count>bestCount){bestCount=count;best=index}});
 return bestCount>0?best:-1;
}
function showMapping(rows,headerIndex,columns){
 importSheetRows=rows;importHeaderIndex=headerIndex;
 const labels=headerLabels(rows[headerIndex]||[]);
 const fill=(id,guess)=>{
  const select=$(id);select.replaceChildren();
  for(let i=0;i<labels.length;i++){const option=document.createElement('option');option.value=String(i);option.textContent=labels[i];select.append(option)}
  select.value=String(guess>=0?guess:0);
 };
 let symbolGuess=columns.symbol>=0?columns.symbol:0;
 const used=[symbolGuess];
 let quantityGuess=columns.quantity>=0?columns.quantity:guessNumberColumn(rows,headerIndex,used);
 if(quantityGuess<0)quantityGuess=used[0];
 used.push(quantityGuess);
 let priceGuess=columns.price>=0?columns.price:guessNumberColumn(rows,headerIndex,used);
 if(priceGuess<0)priceGuess=quantityGuess;
 fill('mapSymbol',symbolGuess);fill('mapQuantity',quantityGuess);fill('mapPrice',priceGuess);
 const exchangeSelect=$('mapExchange');exchangeSelect.replaceChildren();
 const none=document.createElement('option');none.value='-1';none.textContent='None';exchangeSelect.append(none);
 for(let i=0;i<labels.length;i++){const option=document.createElement('option');option.value=String(i);option.textContent=labels[i];exchangeSelect.append(option)}
 exchangeSelect.value=String(columns.exchange>=0?columns.exchange:-1);
 $('importMapping').hidden=false;
 $('importPreview').textContent=`The file has ${labels.length} columns and the header row is row ${headerIndex+1}. Pick which column is which.`;
 $('importList').replaceChildren();$('importSave').disabled=true;
}
async function useSheet(rows,password){
 const best=findHeaderRow(rows);
 const auto=mapBrokerRows(rows);
 if(!auto.error)return await finishMapping(auto);
 showMapping(rows,best.index<0?0:best.index,best.columns);
}
async function openImportFile(password){
 if(!importFile)return;
 const spreadsheet=/\.(xlsx|xls)$/i.test(importFile.name);
 $('importError').textContent='';$('importPreview').textContent='Reading the file…';
 $('importList').replaceChildren();$('importSave').disabled=true;$('importMapping').hidden=true;
 try{
  let buffer=await importFile.arrayBuffer();
  if(spreadsheet){
   const response=await fetch('/api/unlock',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({data:bytesToBase64(buffer),password:password||''}),signal:AbortSignal.timeout(25000)});
   const result=await response.json().catch(()=>({}));
   if(result.needsPassword){
    $('importPasswordField').hidden=false;$('importPassword').value=password||'';
    $('importPreview').textContent='This file is password-protected. Enter the password for the file, then press Open file.';
    $('importPassword').focus();return;
   }
   if(!response.ok)throw Error(result.error||'Could not open this file.');
   $('importPasswordField').hidden=true;$('importPassword').value='';
   if(result.data)buffer=base64ToBytes(result.data);
  }
  let sheets;
  if(spreadsheet){
   if(typeof XLSX==='undefined')throw Error('The spreadsheet reader could not be loaded. Save the file as CSV and try again.');
   const book=XLSX.read(buffer,{type:'array'});
   sheets=book.SheetNames.map(name=>XLSX.utils.sheet_to_json(book.Sheets[name],{header:1,raw:true,defval:''}).filter(row=>row.some(cell=>String(cell).trim()!=='')));
  }else{
   sheets=[parseDelimited(new TextDecoder().decode(buffer))];
  }
  sheets=sheets.filter(rows=>rows.length>1);
  if(!sheets.length)throw Error('This file looks empty.');
  // Several sheets are common (Equity, Mutual funds...). Use the one that looks most like holdings.
  let bestRows=sheets[0],bestScore=-1;
  for(const rows of sheets){
   const best=findHeaderRow(rows);
   if(best.score>bestScore){bestScore=best.score;bestRows=rows}
  }
  await useSheet(bestRows,password);
 }catch(error){$('importPreview').textContent='';$('importError').textContent=explain(error)}
}
$('importFile').onchange=event=>{
 const file=event.target.files&&event.target.files[0];
 if(!file)return;
 importFile=file;
 $('importPasswordField').hidden=true;$('importPassword').value='';$('importMapping').hidden=true;
 openImportFile('');
};
$('importUnlock').onclick=()=>openImportFile($('importPassword').value);
$('importPassword').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();openImportFile($('importPassword').value)}};
$('importChangeColumns').onclick=()=>{
 if(!importSheetRows)return;
 showMapping(importSheetRows,importHeaderIndex,importColumns||{symbol:-1,quantity:-1,price:-1,exchange:-1});
};
$('mapApply').onclick=async()=>{
 if(!importSheetRows)return;
 $('importError').textContent='';
 const forced={headerIndex:importHeaderIndex,symbol:$('mapSymbol').value,quantity:$('mapQuantity').value,price:$('mapPrice').value,exchange:$('mapExchange').value};
 const mapped=mapBrokerRows(importSheetRows,forced);
 if(mapped.error){$('importError').textContent=mapped.error;return}
 try{await finishMapping(mapped)}catch(error){$('importError').textContent=explain(error)}
};
function renderImportPreview(){
 if(!importState)return;
 const memberId=$('importPerson').value;
 const person=members.find(m=>m.id===memberId);
 const rows=importState.rows.filter(r=>importState.ok.has(r.symbol));
 const unmatched=importState.rows.filter(r=>!importState.ok.has(r.symbol));
 const fresh=rows.filter(r=>!holdings.some(h=>h.memberId===memberId&&h.symbol===r.symbol));
 const updates=rows.filter(r=>holdings.some(h=>h.memberId===memberId&&h.symbol===r.symbol));
 const parts=[`${importState.broker} file · ${importState.rows.length} holding row${importState.rows.length===1?'':'s'} found for ${person?person.name:'this person'}.`];
 const map=importState.mapping;
 if(map)parts.push(`Columns used: symbol from "${map.symbol}", quantity from "${map.quantity}", average price from "${map.price}"${map.exchange?`, exchange from "${map.exchange}"`:''}.`);
 if(fresh.length)parts.push(`${fresh.length} will be added.`);
 if(updates.length)parts.push(`${updates.length} already exist and will be updated to the file's quantity and average price.`);
 if(unmatched.length)parts.push(`${unmatched.length} could not be matched to an NSE symbol and will be skipped.`);
 $('importPreview').textContent=parts.join(' ');
 const list=$('importList');list.replaceChildren();
 for(const row of unmatched){
  const line=document.createElement('div');line.className='simple-row';
  const name=document.createElement('div');name.textContent=row.rawSymbol;
  const reason=document.createElement('small');reason.textContent=importState.bad.get(row.symbol)||'No NSE price';name.append(reason);
  const amount=document.createElement('span');amount.className='amount';amount.textContent=`${row.quantity} @ ${fmt.format(row.buyPrice)}`;
  line.append(name,amount);list.append(line);
 }
 $('importSave').disabled=!rows.length;
 $('importSave').textContent=rows.length?`Import ${rows.length} holding${rows.length===1?'':'s'}`:'Import holdings';
}
$('importForm').onsubmit=async event=>{
 event.preventDefault();
 if(!importState)return;
 const memberId=$('importPerson').value;
 const rows=importState.rows.filter(r=>importState.ok.has(r.symbol)).map(r=>({symbol:r.symbol,exchange:r.exchange,quantity:r.quantity,buyPrice:r.buyPrice}));
 if(!rows.length){$('importError').textContent='Nothing in this file could be matched to an NSE symbol.';return}
 $('importSave').disabled=true;
 try{
  const result=await api('/api/app',{method:'POST',body:JSON.stringify({action:'import',memberId,rows})});
  $('importDialog').close();
  const counts=result.imported||{};
  await loadHoldings();
  if(counts.added||counts.updated)$('status').textContent=`Imported: ${counts.added||0} added, ${counts.updated||0} updated`;
 }catch(error){$('importError').textContent=explain(error);$('importSave').disabled=false}
};

$('refresh').onclick=refresh;
if($('researchRefresh'))$('researchRefresh').onclick=()=>loadResearch(true);
if($('researchRefresh2'))$('researchRefresh2').onclick=()=>loadResearch(true);
render();init();
timer=setInterval(()=>{if(user&&!document.hidden&&marketOpen())refresh()},60_000);
// An installed app must not keep running an old build: check for a new service
// worker, and offer a reload when one takes over.
if('serviceWorker' in navigator){
 const askToReload=()=>{
  if(document.getElementById('updateBar'))return;
  const bar=document.createElement('div');bar.id='updateBar';
  bar.style.cssText='position:fixed;left:50%;transform:translateX(-50%);bottom:78px;z-index:60;background:#15213b;color:#fff;font-size:12px;padding:10px 12px;border-radius:12px;display:flex;align-items:center;gap:10px;box-shadow:0 8px 24px #15213b33';
  const text=document.createElement('span');text.textContent='New version available';
  const button=document.createElement('button');button.type='button';button.textContent='Reload';
  button.style.cssText='background:#fff;color:#15213b;border:0;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:700';
  button.onclick=()=>location.reload();
  bar.append(text,button);document.body.append(bar);
 };
 navigator.serviceWorker.register('/sw.js').then(registration=>{
  registration.update().catch(()=>{});
  setInterval(()=>registration.update().catch(()=>{}),30*60*1000);
  registration.addEventListener('updatefound',()=>{
   const worker=registration.installing;
   if(!worker)return;
   worker.addEventListener('statechange',()=>{if(worker.state==='installed'&&navigator.serviceWorker.controller)askToReload()});
  });
 }).catch(()=>{});
 navigator.serviceWorker.addEventListener('controllerchange',()=>{if(navigator.serviceWorker.controller)askToReload()});
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user&&marketOpen())refresh()});
window.addEventListener('resize',()=>{if(user)drawValueChart()});
})();
