const S=[
{type:'cover',tag:'GUIDE · vLLM',title:'Your GPU bill is a scheduling problem',sub:'Production techniques that raise tokens per GPU-hour, so each token costs less. Scroll for the full playbook.',
 flow:[['Requests'],['vLLM scheduler','hot'],['KV cache'],['GPU','end']],
 lbl:'The one formula to optimize',
 note:'<b>Cost per 1M tokens = GPU $ per hour ÷ tokens per hour.</b> Every technique here raises the bottom number or avoids a GPU call.',
 trade:'Measure first. Track TTFT p95, inter-token latency p95, tokens/s per GPU, cache hit rate and cost per successful task.'},
{tag:'WAY 1 OF 5 · MEMORY',title:'PagedAttention',sub:'Store the KV cache in small blocks, not one big slab per request.',
 flow:[['Sequence'],['Block table','hot'],['Physical KV blocks'],['More requests per GPU','end']],
 lbl:'What changes',two:[['Before','one contiguous KV slab, slack wasted'],['After','fixed blocks, allocated on demand','hot']],
 why:'The vLLM paper reports 2–4x higher throughput than earlier serving systems at similar latency, mainly from near-zero KV memory waste.',
 ben:'More concurrent sequences fit in the same VRAM, so one GPU serves more traffic.',
 trade:'Block bookkeeping adds a little overhead. Gains depend on model and workload, so benchmark yours.',
 code:'vllm serve <model> \\\n  --gpu-memory-utilization 0.90 \\\n  --max-model-len 8192'},
{tag:'WAY 2 OF 5 · BATCHING',title:'Continuous batching',sub:'Schedule at every decode step, so finished requests leave and new ones join at once.',
 flow:[['New request'],['Joins next step','hot'],['Finished leave'],['GPU stays busy','end']],
 lbl:'The trade you are making',two:[['Static batch','waits for the slowest sequence'],['Continuous','refills every step','hot']],
 why:'A short answer no longer waits behind a long one, so there are fewer idle GPU cycles and less queueing.',
 ben:'Higher throughput and steadier latency under mixed traffic, with no model change.',
 trade:'Long prompts can stall active decodes. Cap batch size and token budget, and enable chunked prefill.',
 code:'--max-num-seqs 64 \\\n--max-num-batched-tokens 8192 \\\n--enable-chunked-prefill'},
{tag:'WAY 3 OF 5 · PREFIX CACHE',title:'Prefix caching',sub:'Reuse computed KV for an identical prompt prefix and skip that prefill work.',
 flow:[['Prompt'],['Hash blocks','hot'],['Reuse cached KV'],['Prefill new tokens only','end']],
 lbl:'Put the stable part first, so the cache can reuse it',two:[['Stable prefix','system rules, tools, RAG docs','hot'],['Changes every call','the user question']],
 why:'Agents and RAG repeat the same long prefix on every call. Hosted APIs price cache reads far lower too (Anthropic lists 0.1x base input).',
 ben:'Lower time to first token and less prefill compute on repeated prefixes.',
 trade:'Only an exact token match hits. One changed token early in the prompt breaks it. Isolate by tenant and watch evictions.',
 code:'--enable-prefix-caching\n# on by default in recent versions;\n# verify for yours'},
{tag:'WAY 4 OF 5 · ROUTING',title:'Intelligent routing',sub:'Send each request to the cheapest model that still meets its quality bar.',
 flow:[['Request'],['Router','hot'],['Small model'],['Escalate if gate fails','end']],
 lbl:'Route by task, not by prompt length',two:[['Easy / structured','small model, cheap'],['Hard / critical','large model','hot']],
 why:'Cascade cost is C_small + P(escalate) × C_large + C_judge. It only wins when escalations are rare and the judge is cheap.',
 ben:'Large-model spend drops on mixed traffic. Prefix-aware routing also keeps each cache hot on one replica.',
 trade:'A weak router quietly hurts quality. Prefer deterministic validators over model judges, and track quality per segment.'},
{tag:'ROUTING · MEANING',title:'Routing in plain words',sub:'Not every question needs the biggest model. Pay the big price only when you must. Think of hospital triage: simple cases go to a clinic, hard cases go to a specialist.',
 flow:[['Question'],['Router decides','hot'],['Small model'],['Large model','end']],
 steps:[['Router','The step that picks a model before answering.'],
 ['Threshold','A cutoff number. Above it, keep the cheap answer. Below it, escalate.'],
 ['Cascade','Try the cheap model first. If the answer is not good enough, use the big one.'],
 ['Escalation rate','Share of requests that move to the big model. Lower means more savings.'],
 ['Quality gate','The check that decides if an answer is good enough.'],
 ['Fallback','Switch model only when a call fails. It is for outages, not for cost.']]},
{tag:'ROUTING · TYPES',title:'Four ways to route',sub:'Start simple. Add smarter routers only when data justifies it.',
 steps:[['Rules','If task is X, use model Y. Easy to explain and debug. Start here.'],
 ['Classifier','A small model predicts which model will succeed. Needs labeled data.'],
 ['Cascade','No prediction. Try cheap, check the answer, escalate if it fails.'],
 ['Learned or bandit','Improves from feedback over time. Powerful, but hard to control.']],
 trade:'Best first setup: rules for obvious cases, plus a cascade for the rest. Never route on prompt length alone.'},
{tag:'CASCADE · HOW IT WORKS',title:'The cascade, step by step',sub:'Cheap first. Escalate only when the gate says no.',
 flow:[['Small model answers'],['Gate: good enough?','hot'],['Yes: return it'],['No: large model','end']],
 note:'<b>Cost per request = C_small + P(escalate) × C_large + C_judge</b>',
 html:`<div class="calc rc"><label>Small model $/1M<input id="r1" type="number" value="1" min="0" step="0.1"></label><label>Large model $/1M<input id="r2" type="number" value="10" min="0" step="0.1"></label><label>Judge or check $/1M<input id="r3" type="number" value="0.2" min="0" step="0.1"></label><label>Escalation %<input id="r4" type="number" value="20" min="0" max="100"></label><div class="note" id="ro"></div></div>`,
 steps:[['Small model answers','Every request starts on the cheap model.'],
 ['Score the answer','Run a check: tests, schema, citations or a confidence score.'],
 ['Pass: return it','This is where the saving happens.'],
 ['Fail: escalate','Send the same request to the large model.'],
 ['Log both outcomes','You need them later to tune the threshold.']],
 trade:'Escalated requests pay twice and wait longer. If too many escalate, a cascade costs more than using the large model alone. Prices above are examples.'},
{tag:'ROUTING · SIGNALS',title:'Which quality signal to trust',sub:'The gate is only as good as its signal.',
 steps:[['Deterministic checks','Best. Unit tests, schema validation, citation checks, exact match.'],
 ['Verifier model','A second model grades the answer. Useful, but it can be wrong and adds cost.'],
 ['Uncertainty scores','Token probability or agreement across samples. Calibrate on labeled data first.'],
 ['Task rules','Code, math or legal always go large. Simple FAQ goes small.']],
 trade:'A model saying it is confident is not proof. Test every signal against labeled outcomes.'},
{tag:'THRESHOLD · FINDING IT',title:'How to find the threshold',sub:'The threshold is a dial between cost and quality. Set it with data, not a guess.',
 lbl:'What the dial does',two:[['Set too low','accepts weak answers, quality drops'],['Set too high','escalates too much, little saving','hot']],
 steps:[['Collect a labeled set','Hundreds of real queries. Run both models on each.'],
 ['Score the small model','Mark every answer pass or fail with your quality check.'],
 ['Record the signal','For each query, save the confidence or gate score.'],
 ['Sweep the cutoff','Try low to high. At each cutoff, compute quality, escalation rate and cost.'],
 ['Pick the cheapest safe cutoff','Lowest cost that still meets minimum quality, per segment.'],
 ['Re-check on live traffic','Shadow, then canary. Re-tune when traffic drifts.']]},
{tag:'PRODUCTION · LITELLM GATEWAY',title:'Route through a gateway',sub:'Apps call one logical model name. The gateway picks the deployment.',
 flow:[['App'],['LiteLLM proxy','hot'],['vLLM small / large'],['API fallback','end']],
 lbl:'Do not confuse these two',two:[['Fallback','same quality, other provider, on errors'],['Cascade','cheap first, escalate if the gate fails','hot']],
 ben:'Swap models and set budgets and rate limits per team, with no app change.',
 trade:'Fallback is for outages. Cascade is for cost. Log every routing decision with cost and quality.',
 code:'model_list:\n - model_name: chat-fast\n   litellm_params:\n     model: hosted_vllm/small\n     api_base: http://vllm-s:8000/v1\n - model_name: chat-strong\n   litellm_params:\n     model: hosted_vllm/large'},
{tag:'STEP BY STEP · BATCHING',title:'Tune batching in 5 steps',sub:'Raise throughput without breaking your latency SLO.',
 steps:[['Measure','Read vLLM metrics: running and waiting requests, KV cache usage.'],
 ['Set limits','Size max-num-seqs and max-num-batched-tokens from KV capacity.'],
 ['Chunk prefill','Keeps decode smooth when long prompts arrive.'],
 ['Load test','Replay real prompt and output lengths at target concurrency.'],
 ['Pick the knee','Keep the setting where p95 still meets the SLO.']],
 trade:'Bigger batches raise throughput but also inter-token latency. Separate live traffic from offline bulk jobs.'},
{tag:'MORE LEVERS · MODEL',title:'Quantize, then speculate',sub:'Shrink the model first. Add speculative decoding only if decode-bound.',
 flow:[['FP16 weights'],['AWQ / FP8','hot'],['Fewer GB per replica'],['Cheaper GPU','end']],
 lbl:'Two different tools',two:[['Quantization','less memory, more concurrency','hot'],['Speculative decoding','draft proposes, target verifies']],
 why:'Smaller weights fit cheaper GPUs and free VRAM for KV cache. Speculative decoding helps only when draft acceptance is high.',
 trade:'Quantization can cost accuracy. Run your golden eval set before and after, per segment.',
 code:'--quantization awq\n--kv-cache-dtype fp8'},
{tag:'PRODUCTION · OPERATIONS',title:'Prove the saving',sub:'A cost cut only counts if latency and quality hold.',
 steps:[['Self-host or API?','Compare GPU $/hr at real utilization with token prices. Low utilization favors APIs.'],
 ['Alert on','TTFT p95, inter-token p95, queue depth, KV usage, cache hit rate.'],
 ['Autoscale','On queue depth, with warm replicas for slow model loads.'],
 ['Protect','Per-tenant cache isolation, rate limits, overload fallback.'],
 ['Gate releases','Golden eval set, shadow traffic, canary, rollback.']]},
{tag:'STEP ZERO · MEASURE',title:'Measure your workload first',sub:'The right fix depends on where the time goes.',
 flow:[['Log traffic'],['Length stats','hot'],['Find bottleneck'],['Pick the lever','end']],
 lbl:'Match the bottleneck to the fix',
 steps:[['Prefill-bound','Long prompts, slow first token: trim context, prefix cache, chunked prefill.'],
 ['Decode-bound','Long outputs, slow tokens: cap output, quantize, speculative decoding.'],
 ['Memory-bound','KV cache full, low concurrency: quantize KV, shorter context.'],
 ['Queue-bound','Requests waiting: batching limits, more replicas, autoscaling.']],
 trade:'Log input and output tokens per request, with p50 and p95 lengths. Averages hide the long tail.'},
{tag:'CHEAPEST WIN · CONTEXT',title:'Trim tokens before you serve them',sub:'Fewer tokens beat faster tokens.',
 flow:[['Full prompt'],['Trim and cap','hot'],['Shorter prefill'],['Cheaper call','end']],
 lbl:'Where tokens hide',two:[['Input','RAG chunks, chat history, long instructions'],['Output','verbose answers, no max_tokens cap','hot']],
 why:'Output tokens are decoded one at a time and usually cost more than input tokens, so a short output format often saves more than tuning.',
 ben:'Cuts prefill, KV memory and decode time at once, with no infrastructure change.',
 trade:'Trim the wrong tokens and answers get worse. Re-run evals after every trim.',
 code:'max_tokens=256\n# retrieve top-4 chunks, not top-20\n# summarize turns older than 6'},
{tag:'GATE · QUALITY',title:'Evals decide every change',sub:'No cost cut ships until it passes quality.',
 flow:[['Golden set'],['Run old vs new','hot'],['Score per segment'],['Ship or roll back','end']],
 lbl:'What a gate contains',two:[['Golden set','hundreds of real queries with expected outcomes'],['Gates','minimum quality per segment, p95 latency, error rate','hot']],
 why:'Averages hide damage. A change can save 40% and still fail a small, critical segment.',
 ben:'You can cut cost aggressively, because every change is measured and reversible.',
 trade:'Judge models are biased. Use deterministic checks first (tests, schema, citations) and refresh the set as traffic drifts.'},
{tag:'CAPACITY · COST MATH',title:'Know your cost per 1M tokens',sub:'Example numbers. Replace them with values you measured on your own GPU.',
 html:`<div class="calc"><label>GPU price $/hr<input id="c1" type="number" value="2" min="0" step="0.1"></label><label>Tokens/s per GPU<input id="c2" type="number" value="1500" min="1"></label><label>Utilization %<input id="c3" type="number" value="50" min="1" max="100"></label><label>API $ per 1M tokens<input id="c4" type="number" value="1" min="0" step="0.1"></label><label>Layers<input id="k1" type="number" value="32" min="1"></label><label>KV heads<input id="k2" type="number" value="8" min="1"></label><label>Head dim<input id="k3" type="number" value="128" min="1"></label><label>Bytes per value<input id="k4" type="number" value="2" min="1"></label><label>Tokens per sequence<input id="k5" type="number" value="4000" min="1"></label><label>Free VRAM for KV (GB)<input id="k6" type="number" value="30" min="0"></label><div class="note" id="co"></div></div>`,
 trade:'Low utilization is what makes self-hosting expensive. KV math is a first-order estimate, so confirm with real engine measurements.'},
{tag:'PRODUCTION · RELIABILITY',title:'Stay up under load',sub:'A cost cut fails if the service falls over.',
 steps:[['Autoscale','On queue depth or running requests, not CPU.'],
 ['Warm replicas','Model loads are slow, so keep a minimum number warm.'],
 ['Admission control','Cap queue length, set timeouts, return 429 early.'],
 ['Watch KV pressure','If preemptions climb, lower max-num-seqs or context length.'],
 ['Fail over','Send traffic to a second replica or an API fallback on errors.']],
 trade:'Blind retries during overload make it worse. Use backoff and retry budgets.'},
{tag:'METHOD · BENCHMARKING',title:'Benchmark like production',sub:'A bad benchmark gives a confident wrong answer.',
 steps:[['Real traffic shape','Replay real prompt and output lengths, not one fixed prompt.'],
 ['Warm up','Discard the first requests. Compilation and cold caches skew them.'],
 ['Sweep concurrency','Test from low load to saturation and read the curve.'],
 ['Report tails','p50 and p95 for TTFT and inter-token latency, plus error rate.'],
 ['Change one thing','Re-run the full matrix on the same hardware after each change.']],
 code:'# vLLM ships a serving benchmark:\n# vllm bench serve --help\n# (name and flags vary by version)'},
{tag:'SCALE · MULTI-GPU',title:'When one GPU is not enough',sub:'Parallelism costs communication. Use the least you need.',
 flow:[['Model fits?'],['Tensor parallel','hot'],['Pipeline / replicas'],['Disaggregate','end']],
 lbl:'Scale-out choices',two:[['Tensor parallel','split layers across GPUs, needs fast links'],['More replicas','simplest way to add throughput','hot']],
 why:'If the model fits on one GPU, replicas usually beat sharding, because sharding adds GPU-to-GPU traffic.',
 ben:'Pick the cheapest GPU that fits weights plus KV cache, then scale out.',
 trade:'Prefill/decode disaggregation helps at large scale but adds routing and KV transfer complexity. Spot GPUs are cheaper but need graceful interruption.',
 code:'--tensor-parallel-size 2'},
{tag:'MORE LEVERS · TRAFFIC',title:'Three more savings',sub:'Avoid the call, delay the call, or shrink the model.',
 steps:[['Semantic cache','Reuse answers to repeated questions. Tune the threshold on real traffic and skip personal or time-sensitive answers.'],
 ['Batch API','Major hosted APIs offer about 50% off for offline jobs that can wait up to 24 hours.'],
 ['Distillation','Train a small model on a large model\u2019s answers for one narrow task, then verify on your own test set.']],
 trade:'Each one has a quality or freshness risk. Gate them with evals like any other change.'},
{tag:'PRODUCTION · OBSERVABILITY',title:'See cost where it happens',sub:'Attribute every token to a feature, team and tenant.',
 steps:[['Log per request','Model, route, tokens in and out, cache hit, latency, outcome.'],
 ['One dashboard','vLLM metrics and gateway logs side by side.'],
 ['Budgets','Token quotas and alerts per team and feature.'],
 ['Cost per successful task','Divide total spend by accepted, correct results.']]},
{tag:'PRODUCTION · SECURITY',title:'Cheap must still be safe',sub:'Optimizations add shared state. Protect it.',
 steps:[['Isolate caches','Never share prefix or semantic cache across tenants or permissions.'],
 ['Keep PII out','Skip personal data in semantic caches and use short TTLs.'],
 ['Untrusted input','User text must not steer the router or leak system prompts.'],
 ['Lock the gateway','Auth, per-key rate limits and audit logs.']]},
{tag:'PRODUCTION · FAILURE MODES',title:'What usually goes wrong',sub:'Check these before blaming the model.',
 steps:[['Cache thrashing','A prompt change early in the text drops prefix hit rate to near zero.'],
 ['Limits set too high','Big batches raise throughput but can blow up p95 latency or run out of memory.'],
 ['Version drift','Upgrading vLLM can change defaults and flags. Pin versions and re-benchmark.'],
 ['Silent quality loss','A router or quantization can hurt a small segment. Gate per segment.'],
 ['Cold starts','Scale-to-zero looks cheap until a user waits for a model to load.']]},
{tag:'CASE STUDY · EXAMPLE NUMBERS',title:'Worked example: support bot',sub:'How the savings stack up. Illustrative arithmetic, not a measured result.',
 note:'Support bot, 1M requests a month, 1,500 input and 200 output tokens each. Large model priced at $3 in and $15 out per 1M tokens.',
 lbl:'Monthly cost',two:[['Before','$7,500 per month'],['After','about $1,580 per month','hot']],
 steps:[['Baseline','All traffic on the large model: $7,500.'],
 ['Trim context, cap output','1,500 to 1,000 input tokens and 200 to 150 output tokens: $5,250.'],
 ['Prefix caching','600 stable tokens at 80% hit rate, cache reads at 0.1x: about $3,950.'],
 ['Cascade','A model at 1/10 the price answers 70%, and 30% escalate: about $1,580.'],
 ['Gate each step','Run per-segment evals before each step. Keep it only if quality holds.']],
 trade:'Savings depend on your traffic, cache hit rate and escalation rate. This ignores cache-write cost and judge cost.'},
{tag:'SELF-TEST · REVIEW',title:'Can you answer these?',sub:'Design review questions, with short answers.',
 steps:[['PagedAttention vs prefix caching?','One manages KV memory layout. The other reuses KV for identical prefixes.'],
 ['Why does continuous batching help?','Finished sequences leave each step, so slots refill instead of idling.'],
 ['When does a cascade save money?','When escalation is rare and judge cost is low: C_small + P × C_large + C_judge < C_large.'],
 ['When is self-hosting worse than an API?','At low utilization, because you pay for idle GPU hours.'],
 ['How do you prove a saving is safe?','Per-segment evals, shadow traffic, canary and a rollback path.']]},
{type:'recap',title:'SAVE THIS',items:[
 ['PagedAttention','Use it when KV memory limits concurrency.'],
 ['Continuous batching','Use it when traffic is bursty and mixed length.'],
 ['Prefix caching','Use it when every call carries the same bulky prefix.'],
 ['Intelligent routing','Use it when easy and hard requests share traffic.'],
 ['Measure and re-benchmark','Use it after every single change.']],
 cta:'Which one will you test first on your GPU?'},
{tag:'START HERE · OPTIMIZATION ORDER',title:'What to optimize first',sub:'Do these in order. Keep a change only if cost falls and quality holds.',
 steps:[['Baseline','Record quality, TTFT p95, ITL p95, tokens/s, $/1M tokens.'],
 ['Serve on vLLM','PagedAttention and continuous batching, with tuned limits.'],
 ['Add prefix caching','Fix prompt layout first, then watch hit rate.'],
 ['Add routing','LiteLLM gateway, shadow traffic, then a 5% canary.'],
 ['Quantize last','AWQ or FP8 after quality gates. Speculate only if decode-bound.']]}
];
const SEC=[
['start','Start here','Measure first, then optimize in order.',['What to optimize first','Measure your workload first']],
['engine','The vLLM engine','How the serving engine saves memory and time.',['PagedAttention','Continuous batching','Tune batching in 5 steps','Prefix caching','Quantize, then speculate']],
['routing','Routing and cascade','Send each request to the cheapest model that is good enough.',['Intelligent routing','Routing in plain words','Four ways to route','The cascade, step by step','Which quality signal to trust','How to find the threshold','Route through a gateway']],
['levers','Cost levers and quality','Cut tokens and calls, and prove quality holds.',['Trim tokens before you serve them','Three more savings','Evals decide every change','Know your cost per 1M tokens']],
['prod','Production readiness','Keep it fast, safe and observable.',['Prove the saving','Stay up under load','Benchmark like production','When one GPU is not enough','See cost where it happens','Cheap must still be safe','What usually goes wrong']],
['final','Put it together','A worked example, a self-test and the recap.',['Worked example: support bot','Can you answer these?','SAVE THIS']]];
const SRC=S.slice(),by=t=>SRC.find(s=>s.title===t);S.length=0;
S.push(SRC[0],{type:'index',sec:SEC});
SEC.forEach((c,n)=>{S.push({type:'sec',id:'sec-'+c[0],n:n+1,name:c[1],blurb:c[2]});c[3].forEach(t=>{const s=by(t);if(s)S.push(s)})});
SRC.filter(s=>!S.includes(s)).forEach(s=>S.splice(S.length-1,0,s));
const st=document.getElementById('stage');let i=0;
const bars=n=>'<div class="bars">'+[1,2,3,4,5].map(k=>'<i class="'+(k<=n?'on':'')+'"></i>').join('')+'</div>';
function flow(f){return '<div class="flow">'+f.map((b,k)=>(k?'<span class="arr">→</span>':'')+'<div class="box '+(b[1]||'')+'"><b>'+b[0]+'</b></div>').join('')+'</div>'}
function two(t){return '<div class="two">'+t.map(b=>'<div class="box '+(b[2]||'')+'"><b>'+b[0]+'</b>'+b[1]+'</div>').join('')+'</div>'}
function card(i){
  const s=S[i];let h='';
  if(s.type==='sec')return '<div class="sec" id="'+s.id+'"><b>Section '+s.n+'</b><h2>'+s.name+'</h2><p>'+s.blurb+'</p></div>';
  if(s.type==='index')return '<div class="card"><div class="top"><span class="pill">INDEX</span></div><h1>What is inside</h1><ul class="list">'+s.sec.map((c,k)=>'<li><span class="n">'+(k+1)+'</span><div><a href="#sec-'+c[0]+'"><b>'+c[1]+'</b></a><span>'+c[2]+'</span></div></li>').join('')+'</ul><div class="foot"><span>Tap a section to jump</span><span></span></div></div>';
  const way=parseInt((s.tag||'').replace(/\D/g,'')||0);
  if(s.type==='recap'){
    h='<div class="card dark"><div class="top"><span class="pill">RECAP</span></div><h1>'+s.title+'</h1><ul class="list">'+s.items.map((x,k)=>'<li><span class="n">0'+(k+1)+'</span><div><b>'+x[0]+'</b><span>'+x[1]+'</span></div></li>').join('')+'</ul><p class="cta">'+s.cta+'</p>';
  }else{
    h='<div class="card"><div class="top"><span class="pill">'+(s.tag||'')+'</span>'+(s.type==='cover'||!way?'':bars(way))+'</div><h1>'+s.title+'</h1><p class="sub">'+s.sub+'</p>';
    if(s.flow)h+=flow(s.flow);
    if(s.lbl)h+='<div class="lbl">'+s.lbl+'</div>';
    if(s.two)h+=two(s.two);
    if(s.note)h+='<div class="note">'+s.note+'</div>';
    if(s.html)h+=s.html;
    if(s.steps)h+='<ul class="list">'+s.steps.map((x,k)=>'<li><span class="n">'+(k+1)+'</span><div><b>'+x[0]+'</b><span>'+x[1]+'</span></div></li>').join('')+'</ul>';
    if(s.why)h+='<div class="note"><span class="tag w">WHY / EXAMPLE</span>'+s.why+'</div>';
    if(s.ben)h+='<p class="line"><span class="tag b">BENEFIT</span>'+s.ben+'</p>';
    if(s.trade)h+='<p class="line trade"><span class="tag t">TRADE-OFF</span>'+s.trade+'</p>';
    if(s.code)h+='<pre>'+s.code.replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</pre>';
  }
  h+='<div class="foot"><span>'+(i+1)+' / '+S.length+'</span><span>'+(i<S.length-1?'Scroll down':'')+'</span></div></div>';
  return h;
}
function calc(){const v=id=>+document.getElementById(id).value||0;
  const g=v('c1'),t=v('c2'),u=v('c3')/100,a=v('c4');
  const c=t*u>0?g/(t*u*3600)*1e6:0;
  const per=2*v('k1')*v('k2')*v('k3')*v('k4'),n=per*v('k5')>0?Math.floor(v('k6')*1e9/(per*v('k5'))):0;
  document.getElementById('co').innerHTML='<b>Self-host: $'+c.toFixed(2)+' per 1M tokens</b> vs API $'+a.toFixed(2)+'. '+(c<a?'Self-hosting is cheaper at this utilization.':'The API is cheaper at this utilization.')+'<br><b>KV cache: about '+n+' concurrent sequences</b> ('+(per/1024).toFixed(0)+' KB per token).'}
function rcalc(){const v=id=>+document.getElementById(id).value||0;
  const s=v('r1'),l=v('r2'),j=v('r3'),p=v('r4')/100,e=s+p*l+j;
  document.getElementById('ro').innerHTML='<b>Cascade: $'+e.toFixed(2)+' per 1M</b> vs always-large $'+l.toFixed(2)+'. '+(l>0?(e<l?'Saving '+((1-e/l)*100).toFixed(0)+'%.':'No saving at this escalation rate.')+' Break-even escalation: '+Math.max(0,((l-s-j)/l*100)).toFixed(0)+'%.':'')}
function render(){st.innerHTML=S.map((_,k)=>card(k)).join('');if(document.getElementById('c1')){document.querySelectorAll('.calc:not(.rc) input').forEach(e=>e.oninput=calc);calc()}if(document.getElementById('r1')){document.querySelectorAll('.rc input').forEach(e=>e.oninput=rcalc);rcalc()}}
const pi=document.getElementById('pi');
function prog(){const h=document.documentElement;pi.style.width=(100*h.scrollTop/Math.max(1,h.scrollHeight-h.clientHeight))+'%'}
addEventListener('scroll',prog,{passive:true});
render();prog();
