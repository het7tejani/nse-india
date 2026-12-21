// Holdings front end. The server keeps accounts and each account's people.
(() => {
'use strict';
let user=null,authMode='login',authEpoch=0;
const fmt=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:2,maximumFractionDigits:2});
const pct=n=>`${n>=0?'+':''}${n.toFixed(2)}%`;
const money=n=>`${n>0?'+':''}${fmt.format(n)}`;
let members=[];let holdings=[];let quotes={},sales=[],sectors={},snapshots=[];let salesError='',snapshotError='';let sellIndex=null;let loading=false;let lastUpdate=null;let editing=null;let timer;let selectedStock=null,searchSeq=0,searchTimer;
const $=id=>document.getElementById(id);
function explain(error){return error?.message || 'Something went wrong. Try again.'}
async function api(path,options){const response=await fetch(path,Object.assign({credentials:'same-origin',headers:{'content-type':'application/json'}},options||{}));const text=await response.text();let body=null;try{body=text?JSON.parse(text):null}catch{body=null}if(!response.ok){const error=new Error(body&&body.error?body.error:`Request failed (${response.status})`);error.status=response.status;error.code=body&&body.code;throw error}return body}
async function describe(error){const msg=explain(error);if(!navigator.onLine)return 'You are offline. Reconnect and try again.';if(/failed to fetch|networkerror|load failed|network request failed/i.test(msg))return 'Could not reach the portfolio service. Check your connection and try again.';return msg}
async function loadHoldings(){
 const epoch=authEpoch;
 let data;
 try{data=await api('/api/app')}catch(error){
  if(epoch!==authEpoch)return;
  if(error.status===401||error.status===409){await showSession(false);$('authError').textContent=error.message;return}
  $('status').textContent='Could not load holdings: '+explain(error);$('dot').className='dot bad';return;
 }
 if(epoch!==authEpoch)return;
 members=(data.members||[]).map(m=>({id:m.id,name:m.name}));
 holdings=(data.holdings||[]).map(row=>({id:row.id,memberId:row.memberId,symbol:row.symbol,quantity:Number(row.quantity),buyPrice:Number(row.buyPrice)}));
 sales=(data.sales||[]).map(x=>({id:x.id,memberId:x.memberId,symbol:x.symbol,quantity:Number(x.quantity),buy_price:Number(x.buy_price),sell_price:Number(x.sell_price),sold_at:x.sold_at}));
 snapshots=(data.snapshots||[]).map(x=>({market_day:x.day,value:Number(x.value)}));
 salesError='';snapshotError='';quotes={};lastUpdate=null;
 await loadSectors();render();renderSales();drawChart();refresh();
}
async function showSession(signedIn,account){
 authEpoch++;user=signedIn?(account||{name:'',email:''}):null;members=[];holdings=[];quotes={};sales=[];sectors={};snapshots=[];lastUpdate=null;
 $('bootStatus').hidden=true;$('authPanel').hidden=!!user;$('dashboard').hidden=!user;$('publicHeader').hidden=!!user;
 $('sidebarName').textContent=user?(user.name||'Your portfolio'):'';$('sidebarEmail').textContent=user?(user.email||''):'';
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
$('signOut').onclick=async()=>{try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'logout'})})}catch{}await showSession(false)};
function setValue(id,value,kind){$(id).textContent=value;$(id).classList.toggle('positive',kind>0);$(id).classList.toggle('negative',kind<0)}
function cell(text,className){let c=document.createElement('td');c.textContent=text;if(className)c.className=className;return c}
function memberName(id){const m=members.find(x=>x.id===id);return m?m.name:'—'}
function memberOf(id){return members.find(x=>x.id===id)||members[0]||null}
function render(){
 if(!user)return;
 renderPeople();
 $('count').textContent=`(${holdings.length})`;$('refresh').hidden=!holdings.length;
 const invested=holdings.reduce((a,h)=>a+h.quantity*h.buyPrice,0);setValue('invested',fmt.format(invested),0);
 let current=0,coveredInvested=0,day=0,priced=0,dayCount=0;
 for(const h of holdings){let q=quotes[h.symbol];if(q&&Number.isFinite(q.price)){current+=h.quantity*q.price;coveredInvested+=h.quantity*h.buyPrice;priced++;if(q.previousClose){day+=h.quantity*(q.price-q.previousClose);dayCount++}}}
 const complete=priced===holdings.length&&priced>0;
 setValue('current',!holdings.length?fmt.format(0):priced?fmt.format(current):'—',0);$('currentNote').textContent=!holdings.length?'Add holdings to begin':complete?'All holdings priced':`${priced}/${holdings.length} holdings priced - partial value`;
 setValue('profit',!holdings.length?fmt.format(0):priced?money(current-coveredInvested):'—',!holdings.length?0:priced?current-coveredInvested:0);$('profitPct').textContent=!holdings.length?'Since purchase':priced?`${pct((current-coveredInvested)/coveredInvested*100)}${complete?'':' · partial holdings'}`:'Since purchase';
 setValue('dayProfit',!holdings.length?fmt.format(0):dayCount?money(day):'—',dayCount?day:0);renderSectors();renderSales();drawChart();
 $('dot').className='dot '+(loading?'':complete?'ok':'bad');$('status').textContent=loading?'Updating prices…':!holdings.length?'No holdings yet':lastUpdate?`${complete?'Updated':'Some prices unavailable'} · ${lastUpdate.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}`:'Waiting for prices';
 let body=$('body');body.replaceChildren();if(!holdings.length){let e=document.createElement('div');e.className='empty';e.innerHTML='<div class="empty-mark">↗</div><h3>No holdings yet</h3><p>Add your first NSE stock to see your portfolio here.</p><button class="button" id="addEmpty">+ Add holding</button>';body.append(e);$('addEmpty').onclick=()=>open();return}
 const wrap=document.createElement('div');wrap.className='table-wrap';const table=document.createElement('table');const head=document.createElement('thead');const hr=document.createElement('tr');['Stock','Person','Qty','Buy price','Current price','Day change','Invested','Current value','P&L',''].forEach(t=>{let th=document.createElement('th');th.textContent=t;hr.append(th)});head.append(hr);table.append(head);let tb=document.createElement('tbody');
 holdings.forEach((h,i)=>{let q=quotes[h.symbol],valid=q&&Number.isFinite(q.price),prev=valid&&q.previousClose,change=prev?(q.price-prev)/prev*100:null,pnl=valid?(q.price-h.buyPrice)*h.quantity:null;let tr=document.createElement('tr');let name=cell(q?.name || h.symbol,'ticker');let ticker=document.createElement('small');ticker.textContent=h.symbol;name.append(ticker);let sub=document.createElement('small');sub.textContent='NSE · '+(q?.stale?'Stale price':q?.asOf?new Date(q.asOf).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' IST':q?.error||'Awaiting quote');name.append(sub);tr.append(name);tr.append(cell(memberName(h.memberId)));tr.append(cell(String(h.quantity)));tr.append(cell(fmt.format(h.buyPrice)));tr.append(cell(valid?fmt.format(q.price):'—',valid?'strong':'error'));tr.append(cell(change===null?'—':pct(change),change>0?'positive':change<0?'negative':''));tr.append(cell(fmt.format(h.quantity*h.buyPrice)));tr.append(cell(valid?fmt.format(h.quantity*q.price):'—','strong'));let p=cell(pnl===null?'—':money(pnl),pnl>0?'positive':pnl<0?'negative':'');if(pnl!==null){let s=document.createElement('span');s.className='sub';s.textContent=pct((q.price-h.buyPrice)/h.buyPrice*100);p.append(s)}tr.append(p);let ac=document.createElement('td');let actions=document.createElement('div');actions.className='actions';let edit=document.createElement('button');edit.className='icon-btn';edit.textContent='Edit';edit.setAttribute('aria-label',`Edit ${h.symbol}`);edit.onclick=()=>open(i);let del=document.createElement('button');del.className='icon-btn';del.textContent='Delete';del.setAttribute('aria-label',`Delete ${h.symbol}`);del.onclick=async()=>{if(confirm(`Delete ${h.symbol} from your portfolio?`)){try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'delete',id:h.id})})}catch(error){alert(explain(error));return}await loadHoldings()}};let sell=document.createElement('button');sell.className='icon-btn';sell.textContent='Sell';sell.setAttribute('aria-label',`Sell ${h.symbol}`);sell.onclick=()=>openSell(i);actions.append(edit,sell,del);ac.append(actions);tr.append(ac);tb.append(tr)});table.append(tb);wrap.append(table);body.append(wrap)
}
function chooseStock(stock){selectedStock=stock;$('stockSearch').value=stock.name;$('selectedStock').hidden=false;$('selectedStock').textContent=`Selected: ${stock.name} (${stock.symbol})`;$('stockResults').replaceChildren();$('formError').textContent=''}
async function searchStock(query,seq){
 const results=$('stockResults');results.replaceChildren();if(query.trim().length<2)return;
 results.textContent='Searching NSE stocks…';
 try{let response=await fetch('/api/search?q='+encodeURIComponent(query.trim()));let data=await response.json();if(seq!==searchSeq)return;if(!response.ok)throw Error(data.error||'Search unavailable');results.replaceChildren();if(!data.results?.length){results.textContent='No matching NSE stocks. Try a company name or ticker.';return}
 for(const stock of data.results){const option=document.createElement('button');option.type='button';option.className='stock-option';option.setAttribute('role','option');const title=document.createElement('strong');title.textContent=stock.name;const ticker=document.createElement('span');ticker.textContent=stock.symbol;option.append(title,ticker);option.onclick=()=>chooseStock(stock);results.append(option)}
 }catch(e){if(seq===searchSeq)results.textContent=explain(e)}
}
$('stockSearch').oninput=()=>{selectedStock=null;$('selectedStock').hidden=true;const seq=++searchSeq;clearTimeout(searchTimer);searchTimer=setTimeout(()=>searchStock($('stockSearch').value,seq),300)};
let pendingHoldingAfterPerson=false;
function open(i=null){if(i===null&&!members.length){pendingHoldingAfterPerson=true;openPerson(null);return}editing=i;selectedStock=null;searchSeq++;clearTimeout(searchTimer);$('form').reset();$('stockResults').replaceChildren();$('selectedStock').hidden=true;$('formError').textContent='';fillPersonSelect(i===null?(members[0]&&members[0].id):holdings[i].memberId);$('formTitle').textContent=i===null?'Add holding':'Edit holding';$('save').textContent=i===null?'Save holding':'Save changes';if(i!==null){let h=holdings[i];$('stockSearch').value=h.symbol;$('quantity').value=h.quantity;$('buyPrice').value=h.buyPrice;if(h.symbol.endsWith('.NS'))chooseStock({symbol:h.symbol,name:quotes[h.symbol]?.name||h.symbol});else $('stockResults').textContent='This saved ticker has no valid quote. Search and select the correct stock.'}$('editor').showModal();$('stockSearch').focus()}
$('addTop').onclick=()=>open();$('close').onclick=$('cancel').onclick=()=>$('editor').close();
function exportPortfolio(){
 if(!user)return;
 const r2=n=>Math.round(n*100)/100;
 if(typeof XLSX==='undefined'){$('status').textContent='Export library could not be loaded.';return;}
 const wb=XLSX.utils.book_new();
 const hrows=[['Stock','Person','Symbol','Qty','Buy price','Current price','Invested','Current value','P&L','P&L %']];
 for(const h of holdings){
  const q=quotes[h.symbol],valid=q&&Number.isFinite(q.price);
  hrows.push([q&&q.name?q.name:h.symbol,memberName(h.memberId),h.symbol,h.quantity,h.buyPrice,
   valid?q.price:null,
   r2(h.quantity*h.buyPrice),
   valid?r2(h.quantity*q.price):null,
   valid?r2((q.price-h.buyPrice)*h.quantity):null,
   valid?pct((q.price-h.buyPrice)/h.buyPrice*100):null]);
 }
 const hws=XLSX.utils.aoa_to_sheet(hrows);
 hws['!cols']=[{wch:28},{wch:16},{wch:10},{wch:12},{wch:12},{wch:14},{wch:14},{wch:12},{wch:10}];
 XLSX.utils.book_append_sheet(wb,hws,'Holdings');
 const srows=[['Person','Symbol','Qty','Buy price','Sell price','Sold on','Realized P&L']];
 let realized=0;
 for(const sl of sales){
  const pnl=r2((Number(sl.sell_price)-Number(sl.buy_price))*Number(sl.quantity));
  realized+=pnl;
  srows.push([memberName(sl.memberId),sl.symbol,Number(sl.quantity),Number(sl.buy_price),Number(sl.sell_price),
   new Date(sl.sold_at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'}),pnl]);
 }
 srows.push([]);
 srows.push(['Total realized P&L','','','','',r2(realized)]);
 const sws=XLSX.utils.aoa_to_sheet(srows);
 sws['!cols']=[{wch:16},{wch:10},{wch:12},{wch:12},{wch:14},{wch:14}];
 XLSX.utils.book_append_sheet(wb,sws,'Sales');
 XLSX.writeFile(wb,'portfolio-'+new Date().toISOString().slice(0,10)+'.xlsx');
}
$('exportBtn').onclick=exportPortfolio;
$('form').onsubmit=async e=>{e.preventDefault();if(!user)return;let symbol=selectedStock?.symbol,quantity=Number($('quantity').value),buyPrice=Number($('buyPrice').value);if(!symbol||!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(buyPrice)||buyPrice<=0){$('formError').textContent='Select an NSE stock and enter quantity and buy price.';return}if(holdings.some((h,j)=>h.symbol===symbol&&j!==editing)){$('formError').textContent='This symbol is already in your holdings. Edit its existing entry instead.';return}
 $('save').disabled=true;
 try{const response=await fetch('/api/quote?symbols='+encodeURIComponent(symbol),{cache:'no-store'});const data=await response.json();if(!response.ok||data.quotes?.[0]?.error||!Number.isFinite(data.quotes?.[0]?.price))throw Error('No current NSE price for this stock. Choose another result or try again.')}catch(error){$('save').disabled=false;$('formError').textContent=explain(error);return}
 const body=editing===null?{action:'add',memberId:$('holdingPerson').value,symbol,name:selectedStock?.name||'',quantity,buyPrice}:{action:'edit',id:holdings[editing].id,quantity,buyPrice};
 try{await api('/api/app',{method:'POST',body:JSON.stringify(body)})}catch(error){$('save').disabled=false;$('formError').textContent=explain(error);return}
 $('save').disabled=false;$('editor').close();await loadHoldings()};
async function refresh(){if(loading||!user||!holdings.length)return;loading=true;render();let symbols=[...new Set(holdings.map(h=>h.symbol))];let next={...quotes};let errors=[];for(let i=0;i<symbols.length;i+=25){try{let r=await fetch('/api/quote?symbols='+encodeURIComponent(symbols.slice(i,i+25).join(',')),{cache:'no-store'});if(!r.ok)throw Error(`Price service HTTP ${r.status}`);let data=await r.json();for(let q of data.quotes||[]){if(q.error){errors.push(`${q.symbol}: ${q.error}`);delete next[q.symbol]}else next[q.symbol]=q}}catch(e){errors.push(e.message);for(let s of symbols.slice(i,i+25))delete next[s]}}quotes=next;lastUpdate=new Date();loading=false;render();recordSnapshot();if(errors.length){$('status').textContent=`Prices unavailable: ${errors[0]}`;$('dot').className='dot bad'}}

function istParts(date=new Date()){const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value]));return {weekday:p.weekday,minute:Number(p.hour)*60+Number(p.minute),day:`${p.year}-${p.month}-${p.day}`}}
function marketOpen(){const p=istParts();return !['Sat','Sun'].includes(p.weekday)&&p.minute>=555&&p.minute<930}
async function loadSales(){renderSales()}
async function loadSnapshots(){drawChart()}
async function loadSectors(){const symbols=[...new Set(holdings.map(h=>h.symbol).filter(s=>s.endsWith('.NS')))];const epoch=authEpoch;const next={};if(!symbols.length){sectors={};renderSectors();return}for(let i=0;i<symbols.length;i+=25){try{const r=await fetch('/api/sector?symbols='+encodeURIComponent(symbols.slice(i,i+25).join(',')));if(!r.ok)throw Error('Sector lookup unavailable');const d=await r.json();for(const x of d.results||[])next[x.symbol]=x.sector||'Unclassified'}catch{for(const symbol of symbols.slice(i,i+25))next[symbol]='Unclassified'}}if(epoch===authEpoch){sectors=next;renderSectors()}}
function renderSectors(){const root=$('sectorRows');root.replaceChildren();if(!holdings.length){root.textContent='Add a holding to see sector allocation.';return}const groups=new Map();let total=0;for(const h of holdings){const label=sectors[h.symbol]||'Unclassified',q=quotes[h.symbol],g=groups.get(label)||{invested:0,current:0,priced:0};g.invested+=h.quantity*h.buyPrice;if(q&&Number.isFinite(q.price)){g.current+=h.quantity*q.price;g.priced+=h.quantity}groups.set(label,g);total+=h.quantity*h.buyPrice}for(const [name,g] of [...groups].sort((a,b)=>b[1].invested-a[1].invested)){let row=document.createElement('div');row.className='simple-row';let label=document.createElement('div');label.textContent=name;let amounts=document.createElement('span');amounts.className='amount';amounts.textContent=`Invested ${fmt.format(g.invested)} · Current ${g.priced?fmt.format(g.current):'—'}`;let share=document.createElement('strong');share.className='pct';share.textContent=total?pct(g.invested/total*100):'—';row.append(label,amounts,share);root.append(row)}}
function renderSales(){const root=$('saleRows');root.replaceChildren();const realized=sales.reduce((sum,x)=>sum+(Number(x.sell_price)-Number(x.buy_price))*Number(x.quantity),0);$('realizedTotal').replaceChildren();$('realizedTotal').append(document.createTextNode('Realized P&L'));const totalLabel=document.createElement('strong');totalLabel.textContent=money(realized);totalLabel.className=realized>0?'positive':realized<0?'negative':'';$('realizedTotal').append(totalLabel);if(salesError){root.textContent=salesError;return}if(!sales.length){root.textContent='No sales recorded yet.';return}for(const sale of sales){const pnl=(Number(sale.sell_price)-Number(sale.buy_price))*Number(sale.quantity);const row=document.createElement('div');row.className='simple-row';const stock=document.createElement('div');stock.textContent=sale.symbol+' · '+memberName(sale.memberId);const date=document.createElement('small');date.textContent=new Date(sale.sold_at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric'});stock.append(date);const amount=document.createElement('span');amount.className='amount';amount.textContent=`${sale.quantity} × ${fmt.format(Number(sale.sell_price))} (bought ${fmt.format(Number(sale.buy_price))})`;const profit=document.createElement('strong');profit.className='pct '+(pnl>0?'positive':pnl<0?'negative':'');profit.textContent=money(pnl);row.append(stock,amount,profit);root.append(row)}}
function openSell(i){sellIndex=i;const h=holdings[i];$('sellForm').reset();$('sellError').textContent='';$('sellStock').textContent=`${h.symbol} · Available: ${h.quantity} shares · Buy price: ${fmt.format(h.buyPrice)}`;$('sellQty').max=String(h.quantity);$('sellDialog').showModal();$('sellQty').focus()}
$('closeSell').onclick=$('cancelSell').onclick=()=>$('sellDialog').close();
$('sellForm').onsubmit=async event=>{event.preventDefault();const h=holdings[sellIndex];if(!h||!user)return;const quantity=Number($('sellQty').value),price=Number($('sellPrice').value);if(!Number.isFinite(quantity)||quantity<=0||quantity>h.quantity||!Number.isFinite(price)||price<=0){$('sellError').textContent='Enter a valid quantity within your holding and a sell price.';return}if(!confirm(`Record sale of ${quantity} ${h.symbol} at ${fmt.format(price)} each?`))return;$('confirmSell').disabled=true;try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'sell',id:h.id,quantity,price})})}catch(error){$('confirmSell').disabled=false;$('sellError').textContent=explain(error);return}$('confirmSell').disabled=false;$('sellDialog').close();await loadHoldings()};
async function recordSnapshot(){if(!user||!marketOpen()||!holdings.length||Object.keys(quotes).length!==holdings.length||snapshotError)return;const epoch=authEpoch,p=istParts(),latest=holdings.map(h=>quotes[h.symbol]);if(latest.some(q=>!q||!Number.isFinite(q.price)||!q.asOf||q.stale))return;const day=istParts(new Date(latest[0].asOf)).day;if(day!==p.day||latest.some(q=>istParts(new Date(q.asOf)).day!==day)||epoch!==authEpoch)return;const value=holdings.reduce((sum,h)=>sum+h.quantity*quotes[h.symbol].price,0);if(snapshots.some(x=>x.market_day===day))return;try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'snapshot',day,value})});if(epoch===authEpoch){snapshots.push({market_day:day,value});drawChart()}}catch{}}
function drawChart(){const canvas=$('valueChart'),note=$('chartNote');if(!canvas)return;const points=snapshots.map(x=>({date:x.market_day,value:Number(x.value)})).filter(x=>Number.isFinite(x.value));note.textContent=snapshotError|| (points.length?'Recorded daily values. Each is a sample when this app was open during market hours, not a closing price or trade-adjusted return.':'Daily values begin when the app is open during market hours and all holdings have prices.');const width=canvas.clientWidth,height=canvas.clientHeight;if(!width||!height)return;const scale=devicePixelRatio||1;canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);const ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.clearRect(0,0,width,height);if(!points.length){ctx.fillStyle='#888';ctx.font='12px Inter, sans-serif';ctx.fillText('No recorded closes yet',12,height/2);return}const values=points.map(x=>x.value),min=Math.min(...values),max=Math.max(...values),range=max-min||Math.max(max*.02,1),pad=20;ctx.strokeStyle='#e6e3df';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(pad,height-pad);ctx.lineTo(width-pad,height-pad);ctx.stroke();ctx.strokeStyle='#242424';ctx.lineWidth=2;ctx.lineJoin='round';ctx.beginPath();points.forEach((x,i)=>{const px=pad+(width-2*pad)*(points.length===1?.5:i/(points.length-1)),py=pad+(height-2*pad)*(1-(x.value-min)/range);if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)});ctx.stroke();ctx.fillStyle='#777';ctx.font='10px Inter, sans-serif';ctx.fillText(points[0].date,pad,height-3);if(points.length>1){const label=points.at(-1).date;ctx.fillText(label,width-pad-ctx.measureText(label).width,height-3)}}
function fillPersonSelect(selected){
 const select=$('holdingPerson');if(!select)return;
 select.replaceChildren();
 for(const m of members){const option=document.createElement('option');option.value=m.id;option.textContent=m.name;select.append(option)}
 if(selected&&members.some(m=>m.id===selected))select.value=selected;
}
function renderPeople(){
 const root=$('personRows');if(!root)return;root.replaceChildren();
 if(!members.length){root.textContent='No people yet. Add a person, then add their holdings.';return}
 for(const m of members){
  const rows=holdings.filter(h=>h.memberId===m.id);
  const sold=sales.filter(x=>x.memberId===m.id);
  let invested=0,current=0,day=0,dayCount=0,priced=0;
  for(const h of rows){invested+=h.quantity*h.buyPrice;const q=quotes[h.symbol];if(q&&Number.isFinite(q.price)){current+=h.quantity*q.price;priced++;if(q.previousClose){day+=h.quantity*(q.price-q.previousClose);dayCount++}}}
  const realized=sold.reduce((sum,x)=>sum+(Number(x.sell_price)-Number(x.buy_price))*Number(x.quantity),0);
  const row=document.createElement('div');row.className='simple-row';
  const who=document.createElement('div');who.textContent=m.name;
  const detail=document.createElement('small');
  detail.textContent=`${rows.length} ${rows.length===1?'holding':'holdings'}${sold.length?` · ${sold.length} sold · realized ${money(realized)}`:''}`;
  who.append(detail);
  const amounts=document.createElement('span');amounts.className='amount';
  amounts.textContent=`Invested ${fmt.format(invested)} · Current ${priced?fmt.format(current):'—'}`;
  const today=document.createElement('strong');today.className='pct '+(day>0?'positive':day<0?'negative':'');
  today.textContent=dayCount?money(day):'—';
  const actions=document.createElement('div');actions.className='actions';
  const edit=document.createElement('button');edit.className='icon-btn';edit.type='button';edit.textContent='Rename';
  edit.onclick=()=>openPerson(m);
  const del=document.createElement('button');del.className='icon-btn';del.type='button';del.textContent='Delete';
  del.onclick=async()=>{
   if(members.length<2){alert('Keep at least one person in the portfolio.');return}
   if(!confirm(`Delete ${m.name} with ${rows.length} holding(s) and ${sold.length} sale(s)? This cannot be undone.`))return;
   try{await api('/api/app',{method:'POST',body:JSON.stringify({action:'deleteMember',memberId:m.id})})}catch(error){alert(explain(error));return}
   await loadHoldings();
  };
  actions.append(edit,del);
  row.append(who,amounts,today,actions);
  root.append(row);
 }
}
let editingPerson=null;
function openPerson(member){
 editingPerson=member||null;
 $('personForm').reset();$('personError').textContent='';
 $('personTitle').textContent=member?'Rename person':'Add person';
 $('personSave').textContent=member?'Save name':'Add person';
 $('personName').value=member?member.name:'';
 $('personDialog').showModal();$('personName').focus();
}
$('addPerson').onclick=()=>openPerson(null);
$('personClose').onclick=$('personCancel').onclick=()=>$('personDialog').close();
$('personForm').onsubmit=async event=>{
 event.preventDefault();
 const name=$('personName').value.trim();
 if(!name){$('personError').textContent='Enter a name.';return}
 $('personSave').disabled=true;
 try{
  const body=editingPerson?{action:'renameMember',memberId:editingPerson.id,name}:{action:'addMember',name};
  await api('/api/app',{method:'POST',body:JSON.stringify(body)});
  $('personDialog').close();await loadHoldings();if(pendingHoldingAfterPerson){pendingHoldingAfterPerson=false;open()}
 }catch(error){$('personError').textContent=explain(error)}
 finally{$('personSave').disabled=false}
};

$('refresh').onclick=refresh;render();init();timer=setInterval(()=>{if(user&&!document.hidden&&marketOpen())refresh()},60_000);document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user&&marketOpen())refresh()});window.addEventListener('resize',()=>{if(user)drawChart()});
})();
