import{a as F,b as Xt}from"./chunk-QV2VOVF2.js";import{E as gt,H as _t,O as Se,P as bt,R as V,a as re,b as ie,d as he,e as J,f as ve,g as B,h as ge}from"./chunk-2IMXO6OX.js";import{A as pt,B as K,C as xe,D as ut,E as ht,K as vt,P as ee,R as P,T as y,a as D,b as q,c as O,f as ke,j,k as dt,l as mt}from"./chunk-LLBO4U4N.js";import{$ as ct,A as at,F as st,G as ot,H as nt,I as rt,J as it,L as Z,M as De,O as qe,U as M,W as i,Z as lt,_ as l,aa as H,ba as I,c as oe,ca as le,da as Oe,e as Ye,f as Ze,j as Je,k as et,n as W,p as He,q as we,t as ne,u as tt}from"./chunk-GZM3LJU2.js";var T=(t,o)=>new Intl.NumberFormat(t).format(o),te=(t,o,e)=>{let a=m=>{let h=e.filter(m).map(p=>p.name);return h.length?le(o,h):null},s=m=>a(h=>h.cadenceReasons.includes("coverage_due")&&h.coverageSetting===m),n=a(m=>m.cadenceReasons.includes("mop_due")),r=s("quick"),d=s("standard"),c=s("heavy_duty");return[n&&t("v4_due_mop","Mop due in {rooms}",{rooms:n}),r&&t("v4_due_quick","Quick vacuum due in {rooms}",{rooms:r}),d&&t("v4_due_optimal","Optimal vacuum due in {rooms}",{rooms:d}),c&&t("v4_due_heavy","Heavy duty vacuum due in {rooms}",{rooms:c})].filter(m=>!!m)},Re=(t,o,e)=>{let a=e.rooms.length,s=e.runBehavior==="ordered";return a===1?s?t("v4_plan_row_ordered_one","1 room \xB7 Top to bottom, as listed"):t("v4_plan_row_rotation_one","1 room \xB7 Longest-waiting rooms first"):s?t("v4_plan_row_ordered","{count} rooms \xB7 Top to bottom, as listed",{count:T(o,a)}):t("v4_plan_row_rotation","{count} rooms \xB7 Longest-waiting rooms first",{count:T(o,a)})},ft=(t,o,e)=>{if(!e.enabled)return null;let a=e.nextRunPreview?.blocker;if(a&&a!=="plan_disabled")return{blocked:t("v4_plan_row_blocked","Needs attention before it can run")};let s=te(t,o,e.nextRunPreview?.rooms??[]);return s.length?{due:s}:null};var Ce=1,_e=100,yt=(t,o,e)=>{if(o)return e;let a=t.trim();if(a==="")return null;let s=Number(a);return Number.isFinite(s)?Math.min(_e,Math.max(Ce,Math.round(s))):e},$t=(t,o)=>t===null?o>0?Ce:null:t+o<Ce?null:Math.min(_e,t+o),Ee=M` .ms-stepper{--ms-local:var(--ms-surface-card);display:inline-grid;flex:none;grid-template-columns:var(--ms-control) minmax(3rem,4.5rem) var(--ms-control);gap:var(--ms-space-1);align-items:center;border:1px solid var(--ms-line-strong);border-radius:var(--ms-radius-sm);background:var(--ms-local);}.ms-stepper--readonly{grid-template-columns:minmax(3rem,4.5rem);}.ms-stepper .ms-btn{border-radius:calc(var(--ms-radius-sm) - 1px);}.ms-stepper input{inline-size:100%;min-inline-size:0;min-block-size:var(--ms-control);margin:0;padding:0;border:0;border-radius:var(--ms-radius-xs);color:var(--ms-text);background:transparent;font:inherit;font-size:var(--ms-t-md);font-weight:var(--ms-w-medium);font-variant-numeric:tabular-nums;text-align:center;appearance:textfield;-moz-appearance:textfield;}.ms-stepper input::-webkit-inner-spin-button,.ms-stepper input::-webkit-outer-spin-button{margin:0;appearance:none;-webkit-appearance:none;}.ms-stepper input::placeholder{color:var(--ms-text-quiet);font-weight:var(--ms-w-medium);opacity:1;}.ms-stepper input:focus-visible{outline:2px solid var(--ms-resolved-indicator,var(--ms-accent));outline-offset:-2px;}.ms-stepper input[readonly]{color:var(--ms-text-quiet);}@media (forced-colors:active){.ms-stepper{border:1px solid CanvasText;}}`,wt=t=>{let{id:o,t:e,value:a}=t,s=t.heldBy!==null,n=i`<input
    id=${o}
    type="number"
    inputmode="numeric"
    min="1"
    max=${_e}
    step="1"
    placeholder=${e("v4_cadence_off","Off")}
    aria-labelledby=${t.labelId}
    aria-describedby=${t.describedBy??l}
    aria-disabled=${s&&!t.readonly?"true":l}
    ?readonly=${t.readonly||s}
    .value=${a===null?"":String(a)}
    @change=${d=>{let c=d.currentTarget,m=t.readonly||s?a:yt(c.value,c.validity.badInput,a);c.value=m===null?"":String(m),m!==a&&t.commit(m)}}
  >`;if(t.readonly)return i`<span class="ms-stepper ms-stepper--readonly">${n}</span>`;let r=d=>{let m=(d<0?a===null:a===_e)?d<0?e("v4_cadence_stepper_off_reason","This schedule is already off."):e("v4_cadence_stepper_max_reason","Every 100 cleans is the longest schedule."):null,h=`${o}-${d<0?"min":"max"}`,p=d<0?e("v4_stepper_decrease","Decrease {label}",{label:t.label}):e("v4_stepper_increase","Increase {label}",{label:t.label});return i`<button
      class="ms-btn ms-btn--icon"
      type="button"
      aria-label=${p}
      aria-controls=${o}
      aria-disabled=${m||s?"true":l}
      aria-describedby=${[m?h:null,t.heldBy].filter(Boolean).join(" ")||l}
      title=${m??l}
      @click=${()=>{!m&&!s&&t.commit($t(a,d))}}
    >${y(d<0?xe:K)}${m?i`<span class="sr-only" id=${h}>${m}</span>`:l}</button>`};return i`<span class="ms-stepper">${r(-1)}${n}${r(1)}</span>`};var ae=["vacuum","mop","vacuum_and_mop"],G=["quick","standard","heavy_duty"],se=(t,o)=>o==="vacuum"?t("vacuum","Vacuum"):o==="mop"?t("mop","Mop"):t("vacuum_and_mop","Vacuum + mop"),Q=(t,o)=>o==="quick"?t("quick","Quick"):o==="standard"?t("standard","Optimal"):t("heavy_duty","Heavy duty"),xt=t=>t("v4_cadence_coverage_requires_vacuum","The vacuum rotation needs a cleaning mode that includes vacuuming, so change the mode or turn the rotation off."),St=(t,o)=>{if(o.includes("coverage_requires_vacuum"))return xt(t);if(o.includes("identity_changed")||o.includes("room_not_on_current_map"))return t("v4_cadence_identity_blocked","This room's schedule was set up on a different map, so it can't run. Review the room's schedule before cleaning.");if(o.includes("shared_schedule_unavailable"))return t("v4_cadence_shared_unavailable","The shared room schedule is unavailable. Review its settings before cleaning.");if(o.includes("mop_progress_unverified")||o.includes("coverage_progress_unverified")){let e=[];return o.includes("mop_progress_unverified")&&e.push(t("v4_cadence_mop_progress_unverified","Can't run this schedule until you reset its mopping progress, which Home Assistant can't confirm.")),o.includes("coverage_progress_unverified")&&e.push(t("v4_cadence_coverage_progress_unverified","Can't run this schedule until you reset its vacuum rotation progress, which Home Assistant can't confirm.")),e.join(" ")}return o.includes("invalid_cadence_policy")?t("v4_cadence_policy_invalid","The room schedule needs review before it can be applied."):null},Yt={scope:"shared",mopEveryN:null,coverageEveryN:null,periodicCoverageSetting:null,doMopNext:!1,doCoverageNext:!1},Me=t=>!!(t&&(t.mopEveryN!==null||t.coverageEveryN!==null)),Zt={quick:(t,o,e)=>o===null?t("v4_cadence_coverage_quick_off","Quick vacuum"):e?t("v4_cadence_coverage_quick_one","Quick vacuum every clean"):t("v4_cadence_coverage_quick","Quick vacuum every {count} cleans",{count:o}),standard:(t,o,e)=>o===null?t("v4_cadence_coverage_optimal_off","Optimal vacuum"):e?t("v4_cadence_coverage_optimal_one","Optimal vacuum every clean"):t("v4_cadence_coverage_optimal","Optimal vacuum every {count} cleans",{count:o}),heavy_duty:(t,o,e)=>o===null?t("v4_cadence_coverage_heavy_off","Heavy duty vacuum"):e?t("v4_cadence_coverage_heavy_one","Heavy duty vacuum every clean"):t("v4_cadence_coverage_heavy","Heavy duty vacuum every {count} cleans",{count:o})},Jt={quick:(t,o)=>o?t("v4_cadence_next_mop_quick","Mop and quick vacuum on the next clean"):t("v4_cadence_next_quick","Quick vacuum on the next clean"),standard:(t,o)=>o?t("v4_cadence_next_mop_optimal","Mop and optimal vacuum on the next clean"):t("v4_cadence_next_optimal","Optimal vacuum on the next clean"),heavy_duty:(t,o)=>o?t("v4_cadence_next_mop_heavy","Mop and heavy duty vacuum on the next clean"):t("v4_cadence_next_heavy","Heavy duty vacuum on the next clean")},ea=(t,o,e)=>e===null?t("v4_cadence_mop_off","Mop"):e===1?t("v4_cadence_mop_interval_one","Mop every clean"):t("v4_cadence_mop_interval","Mop every {count} cleans",{count:T(o,e)}),ta=(t,o,e,a)=>Zt[e](t,a===null?null:T(o,a),a===1),aa=["identity_changed","room_not_on_current_map","shared_schedule_unavailable","invalid_cadence_policy"],be=({room:t,saved:o,catalogRoom:e})=>{let a=t.cadence??Yt,s=e?.sharedCadence,n=s===void 0&&(e?.sharedCadenceReasons?.length??0)>0,r=s!==void 0||n,d=o?.cadence?.scope==="shared",c=s!==void 0&&!d&&t.cadence?.scope==="shared";return{policy:a,shared:s,sharedExists:r,participating:d,joinPending:c,progress:c?e?.sharedCadenceProgress:t.cadenceProgress,reasons:c?e?.sharedCadenceReasons??[]:t.cadenceReasons??[],savedPolicy:o?.cadence,savedProgress:o?.cadenceProgress,sharedFits:!s||(s.mopEveryN===null||t.cleaningMode==="vacuum")&&(s.coverageEveryN===null||t.cleaningMode!=="mop"),sharedBroken:n}},U={mop:{every:"mopEveryN",flag:"doMopNext",next:"nextMopIn",count:"mopProgress"},coverage:{every:"coverageEveryN",flag:"doCoverageNext",next:"nextCoverageIn",count:"coverageProgress"}},Rt=(t,o)=>!!(t.joinPending?t.shared:t.savedPolicy)?.[U[o].flag],Ve=t=>!t.joinPending&&t.savedPolicy!==void 0&&t.savedPolicy.scope!==t.policy.scope,Ct=(t,o)=>{let{every:e,flag:a,next:s,count:n}=U[o],r=t.policy[e];if(!t.progress||r===null)return null;if(!(!t.joinPending&&(Ve(t)||r!==(t.savedPolicy?.[e]??null)||t.policy[a]!==Rt(t,o))))return t.progress[s];let c=Ve(t)?0:t.progress[n];return t.policy[a]||c>=r-1?1:r-c},sa=(t,o)=>{let e=U[o].every,a=t.savedPolicy?.[e]??null;return!t.joinPending&&a!==null&&t.policy[e]!==null&&t.policy[e]!==a},Ie=(t,o)=>{let e=t.policy[U[o].every];return e!==null&&e>1&&(Rt(t,o)||Ct(t,o)!==1)},Et=({room:t},o)=>({mop:!o.reasons.includes("mop_progress_unverified")&&t.cleaningMode!=="vacuum"&&o.policy.mopEveryN===null,coverage:!o.reasons.includes("coverage_progress_unverified")&&t.cleaningMode==="mop"}),kt=(t,o,e,a)=>{let s=e.policy[U[a].every],n=Ct(e,a);return s===null?t("v4_cadence_status_off","Not scheduled"):s===1?t("v4_cadence_status_every","Due every clean"):e.policy[U[a].flag]||n===1?t("v4_cadence_status_next","Due next clean"):sa(e,a)?t("v4_cadence_status_edited","Keeps the progress so far"):Ve(e)||n===null?null:t("v4_cadence_status_in","Due in {count} cleans",{count:T(o,n)})},oa=(t,o,e)=>{let{policy:a,participating:s}=o,n=Me(a);if(o.joinPending)return t("v4_cadence_shared_join_effect","Saving shares this room's progress with every plan that uses it, picking up any progress already counted.");if(s&&a.scope==="plan")return t("v4_cadence_shared_leave_effect","Saving starts new progress for this plan only, and other plans keep the shared schedule.");if(!s&&a.scope==="shared"&&n)return t("v4_cadence_new_shared_effect","Saving creates a schedule shared by every plan that uses this room, starting from zero.");let r=["mop","coverage"].some(d=>a[U[d].every]!==null&&(o.savedProgress?.[U[d].count]??0)>0);return a.scope==="plan"&&n&&!Me(o.savedPolicy)&&!r?t("v4_cadence_new_private_effect","Saving starts progress for this plan only, from zero."):o.savedPolicy&&(a.mopEveryN!==o.savedPolicy.mopEveryN||a.coverageEveryN!==o.savedPolicy.coverageEveryN)?t("v4_cadence_existing_effect","Changing how often keeps the progress, and turning a schedule off pauses it."):s?t("v4_cadence_shared_edit_effect","Changes apply to every plan that uses {room}'s shared schedule.",{room:e}):null},na=(t,o,e)=>{let a=be(e),{policy:s,reasons:n}=a,{room:r,saved:d,name:c}=e,m=s.coverageEveryN!==null,h=(m?null:e.offLevel)??s.periodicCoverageSetting??"heavy_duty",p=N=>n.includes(N),u=p("mop_progress_unverified"),{mop:v,coverage:g}=Et(e,a),f=p("coverage_progress_unverified"),_=!f&&r.cleaningMode==="mop"&&m,b=rt(n.filter(N=>aa.includes(N)),c),S=s.doMopNext||s.doCoverageNext,C=S?s.doMopNext:Ie(a,"mop"),w=S?s.doCoverageNext:Ie(a,"coverage"),z=(N,R,A)=>d!==void 0&&((N??0)>0||!!R||!!d.cadenceReasons?.includes(A));return{policy:s,level:h,mop:{every:s.mopEveryN,label:ea(t,o,s.mopEveryN),status:kt(t,o,a,"mop"),reason:u?t("v4_cadence_mop_progress_unverified","Can't run this schedule until you reset its mopping progress, which Home Assistant can't confirm."):v?t("v4_cadence_mop_requires_vacuum","Can't add a mop schedule until this room's cleaning mode is Vacuum."):null,blocked:v,unverified:u},coverage:{every:s.coverageEveryN,label:ta(t,o,h,s.coverageEveryN),status:kt(t,o,a,"coverage"),reason:f?t("v4_cadence_coverage_progress_unverified","Can't run this schedule until you reset its vacuum rotation progress, which Home Assistant can't confirm."):_?xt(t):g?t("v4_cadence_coverage_available_modes","Can't add a vacuum rotation until this room's cleaning mode includes vacuuming."):null,blocked:g,unverified:f},legacyCoverage:_,roomReason:b?t(b.reasonKey,b.reason,b.reasonPlaceholders):null,sharedHint:a.shared!==void 0&&a.sharedFits&&!a.participating&&s.scope==="shared"&&!Me(s),joinPending:a.joinPending,participating:a.participating,next:C||w?{label:w?Jt[h](t,C):t("v4_cadence_next_mop","Mop on the next clean"),on:S,mop:C,coverage:w,blocked:C&&v?"mop":w&&g?"coverage":null}:null,explanation:oa(t,a,c),scope:s.scope,resettable:{mop:z(d?.cadenceProgress?.mopProgress,d?.cadence?.doMopNext,"mop_progress_unverified"),coverage:z(d?.cadenceProgress?.coverageProgress,d?.cadence?.doCoverageNext,"coverage_progress_unverified")},sharedReason:Be(a)?a.sharedBroken?t("v4_cadence_shared_broken_reason","Can't count across all plans until you fix this room's shared schedule in a plan that uses it."):t("v4_cadence_shared_mode_reason","Can't count across all plans until this room's cleaning mode works with its shared schedule."):null}},Tt=t=>t.shared&&t.sharedFits&&!t.participating?{...t.shared,scope:"shared"}:null,Be=t=>t.sharedExists&&(!t.sharedFits||t.sharedBroken)&&!t.participating,Pt=(t,o,e)=>{let a=be(t),{policy:s}=a;if(a.joinPending)return null;if(e!==null&&!Me(s)&&s.scope==="shared"){let r=Tt(a);if(r)return r;if(Be(a))return Pt({...t,room:{...t.room,cadence:{...s,scope:"plan"}}},o,e)}let n=e!==null&&e>1;return o==="mop"?{...s,mopEveryN:e,doMopNext:n&&s.doMopNext}:e===null?{...s,coverageEveryN:null,doCoverageNext:!1}:s.coverageEveryN===null?{...s,coverageEveryN:e,periodicCoverageSetting:t.offLevel??s.periodicCoverageSetting??"heavy_duty"}:{...s,coverageEveryN:e,doCoverageNext:n&&s.doCoverageNext}},ra=(t,o)=>{let e=be(t);return e.joinPending||e.policy.coverageEveryN===null?null:{...e.policy,periodicCoverageSetting:o}},ia=(t,o)=>{let e=be(t);if(e.joinPending)return null;let a=Ie(e,"mop"),s=Ie(e,"coverage");if(!a&&!s&&!e.policy.doMopNext&&!e.policy.doCoverageNext)return null;let n=Et(t,e);return o&&(a&&n.mop||s&&n.coverage)?null:o?{...e.policy,doMopNext:a,doCoverageNext:s}:{...e.policy,doMopNext:!1,doCoverageNext:!1}},la=(t,o)=>{let e=be(t);return o==="shared"&&Be(e)?null:(o==="shared"?Tt(e):null)??{...e.policy,scope:o}},ca=t=>({...t,scope:"plan",coverageEveryN:null,periodicCoverageSetting:null,doCoverageNext:!1}),da=(t,o)=>o.planDraft.dirty?t("v4_reason_reset_unsaved","Can't reset until you save or cancel your changes."):o.command!=="idle"||o.managedLock||o.activity!=="idle"&&o.activity!=="docked"||o.dataMode!=="live"?t("v4_reason_reset_busy","Can't reset until the robot is idle and the map is live."):null,ma=(t,o,e,a)=>{let s=t.resources.plans.value,n=t.planDraft.id;return{room:o,saved:n?s?.plans.find(r=>r.id===n)?.rooms.find(r=>r.roomId===o.roomId):void 0,catalogRoom:s?.rooms.find(r=>r.roomId===o.roomId),name:e,offLevel:a}},Pe="\0",Te=(t,o)=>{let[e,...a]=t.split(Pe);return a.length?i`${e}<bdi>${o}</bdi>${a.join(o)}`:t},Mt=(t,o,e,a)=>{let{t:s,state:n,held:r}=t,d=n.planDraft,c=ma(n,o,a,t.offLevel),m=na(s,n.locale,{...c,name:Pe}),h=($,k,E="small")=>E==="p"?i`<p class="sched-status sched-reason" id=${$??l}>${y(P)}<span>${k}</span></p>`:i`<small class="sched-status sched-reason" id=${$??l}>${y(P)}<span>${k}</span></small>`,{policy:p,next:u}=m,v=$=>{if(!$||r)return;let k=d.rooms.map((E,x)=>x===e?{...E,cadence:$}:E);t.intent({type:"patch-plan-draft",patch:{rooms:k}})},g={disabled:r?"true":l,described:r??l},f=(...$)=>$.filter(Boolean).join(" ")||null,_=($,k)=>k.reason?h($,k.reason):k.status?i`<small class="sched-status" id=${$}>${k.status}</small>`:l,b=da(s,n),S=!!(r||b),C=($,k,E,x=null)=>i`<button
    class=${k}
    type="button"
    role=${x??l}
    tabindex=${x?"-1":l}
    aria-label=${$==="mop"?s("v4_reset_mop_cadence_button_named","Reset mopping progress for {room}",{room:a}):s("v4_reset_coverage_cadence_button_named","Reset vacuum rotation progress for {room}",{room:a})}
    aria-disabled=${S?"true":l}
    aria-describedby=${r??(b?E:null)??l}
    @click=${()=>{S||!d.id||(t.menu.close(!1),t.intent({type:"request-room-cadence-reset",planId:d.id,roomId:o.roomId,mode:$}))}}
  >${$==="mop"?s("v4_reset_mop_cadence_button","Reset mopping"):s("v4_reset_coverage_cadence_button","Reset vacuum rotation")}</button>`,w=s("v4_room_more_named","More for {room}",{room:a}),{menu:z}=t,N=d.id&&(m.resettable.mop||m.resettable.coverage)?i`<div class="room-more" @keydown=${z.keydown} @focusout=${z.focusout}>
    <button
      class="ms-btn ms-btn--icon"
      type="button"
      aria-label=${w}
      title=${w}
      aria-haspopup="menu"
      aria-expanded=${String(z.open)}
      aria-disabled=${g.disabled}
      aria-describedby=${g.described}
      @click=${()=>{r||z.toggle()}}
    >${y(ke)}</button>
    ${z.open&&!r?i`<div class="menu ms-surface ms-surface--overlay" @mousedown=${$=>$.preventDefault()}>
      <div role="menu" aria-label=${w}>
        ${m.resettable.mop?C("mop","ms-row ms-row--menu","reset-reason","menuitem"):l}
        ${m.resettable.coverage?C("coverage","ms-row ms-row--menu","reset-reason","menuitem"):l}
      </div>
      ${b?i`<div class="reason">${h("reset-reason",b,"p")}</div>`:l}
    </div>`:l}
  </div>`:l,R=($,k,E)=>{let x=`sched-${$}`,ue=k.reason||k.status?`${x}-status`:null;return i`<div class="sched-row">
      <label class="sched-label" id=${`${x}-label`} for=${x}>${k.label}</label>
      <div class="sched-controls">
        ${E}
        ${wt({id:x,labelId:`${x}-label`,label:k.label,value:k.every,describedBy:f(ue,r),heldBy:r??(k.blocked?ue:null),readonly:m.joinPending,t:s,commit:$e=>v(Pt(c,$,$e))})}
      </div>
      ${_(`${x}-status`,k)}
      ${k.unverified&&d.id?i`${C($,"ms-btn ms-btn--secondary",`${x}-reset-reason`)}
        ${b?h(`${x}-reset-reason`,b,"p"):l}`:l}
    </div>`},A=r??(m.coverage.blocked?"sched-coverage-status":null),ye=m.joinPending?l:i`<select
    class="ms-select sched-level"
    aria-label=${s("v4_cadence_level_named","Vacuum level for {room}",{room:a})}
    aria-disabled=${A?"true":l}
    aria-describedby=${A??l}
    .value=${m.level}
    @change=${$=>{let k=$.currentTarget;if(A){k.value=m.level;return}let E=k.value,x=ra(c,E);t.setOffLevel(x?null:E),x&&v(x)}}
  >${G.map($=>i`<option value=${$} ?selected=${$===m.level}>${Q(s,$)}</option>`)}</select>`;return i`<section class="schedule" role="group" aria-label=${s("v4_room_cadence_named","Room schedule for {room}",{room:a})}>
    <div class="schedule-head"><h3>${s("v4_room_schedule","Schedule")}</h3>${N}</div>
    ${m.roomReason?h(null,Te(m.roomReason,a),"p"):l}
    ${m.sharedHint?i`<p class="schedule-note">${Te(s("v4_cadence_shared_available","{room} has a shared schedule, and turning on a row uses it.",{room:Pe}),a)}</p>`:l}
    ${R("mop",m.mop,l)}
    ${R("coverage",m.coverage,ye)}
    ${m.legacyCoverage?i`<button
      type="button"
      class="ms-btn ms-btn--secondary sched-off"
      aria-label=${s("v4_cadence_turn_off_named","Turn off the vacuum rotation in {room}",{room:a})}
      aria-disabled=${g.disabled}
      aria-describedby=${g.described}
      @click=${()=>v(ca(p))}
    >${s("v4_cadence_clear_room_coverage","Turn off")}</button>`:l}
    ${u?i`<div class="switch-row">
      <span class="switch-copy">
        <span id="sched-next-label">${u.label}</span>
        <small id="sched-next-hint">${s("v4_cadence_next_hint","Brings it forward once; the schedule then continues as usual.")}</small>
      </span>
      <button
        class="ms-switch"
        type="button"
        role="switch"
        aria-checked=${String(u.on)}
        aria-labelledby="sched-next-label"
        aria-describedby=${f("sched-next-hint",r??(m.joinPending?"sched-join":u.blocked?`sched-${u.blocked}-status`:null))??l}
        aria-disabled=${r||m.joinPending||u.blocked?"true":l}
        @click=${()=>{u.blocked||v(ia(c,!u.on))}}
      ></button>
    </div>`:l}
    ${m.joinPending?i`<p class="schedule-note" id="sched-join">${Te(s("v4_cadence_join_pending",`Uses {room}'s shared schedule; change it after you save, or choose "In this plan only" under Advanced.`,{room:Pe}),a)}</p>`:l}
    ${m.explanation?i`<p class="schedule-note">${Te(m.explanation,a)}</p>`:l}
    <details class="advanced">
      <summary>${s("v4_advanced","Advanced")}${y(j)}</summary>
      <fieldset class="scope">
        <legend>${s("v4_cadence_scope","Count cleans")}</legend>
        ${[["shared",s("v4_cadence_shared","Across all plans (recommended)")],["plan",s("v4_cadence_this_plan","In this plan only")]].map(([$,k])=>{let E=r??($==="shared"&&m.sharedReason?"sched-scope-reason":null);return i`<label class="scope-row"><input
            type="radio"
            name="sched-scope"
            value=${$}
            .checked=${m.scope===$}
            aria-disabled=${E?"true":l}
            aria-describedby=${E??l}
            @change=${x=>{let ue=E?null:la(c,$);ue?v(ue):x.currentTarget.closest("fieldset")?.querySelectorAll("input").forEach($e=>{$e.checked=$e.value===m.scope})}}
          ><span>${k}</span></label>`})}
        ${m.sharedReason?h("sched-scope-reason",m.sharedReason,"p"):l}
      </fieldset>
      <p class="schedule-note">${s("v4_cadence_description","Only cleans the robot confirms count toward these schedules, and due work stays due until a clean is confirmed.")}</p>
    </details>
  </section>`},L=(t,o)=>o.cleaningMode==="mop"?t("v4_room_setting_mop","Mop"):o.cleaningMode==="vacuum"?o.coverageSetting==="quick"?t("v4_room_setting_vacuum_quick","Vacuum \xB7 Quick"):o.coverageSetting==="standard"?t("v4_room_setting_vacuum_standard","Vacuum \xB7 Optimal"):t("v4_room_setting_vacuum_heavy_duty","Vacuum \xB7 Heavy duty"):o.coverageSetting==="quick"?t("v4_room_setting_vacuum_and_mop_quick","Vacuum + mop \xB7 Quick"):o.coverageSetting==="standard"?t("v4_room_setting_vacuum_and_mop_standard","Vacuum + mop \xB7 Optimal"):t("v4_room_setting_vacuum_and_mop_heavy_duty","Vacuum + mop \xB7 Heavy duty"),pa={mop:(t,o)=>t("v4_room_schedules_mop","Mop every {mop} cleans",{mop:o}),mop_one:t=>t("v4_room_schedules_mop_one","Mop every clean"),quick:(t,o,e)=>t("v4_room_schedules_quick","Quick vacuum every {cov} cleans",{cov:e}),quick_one:t=>t("v4_room_schedules_quick_one","Quick vacuum every clean"),optimal:(t,o,e)=>t("v4_room_schedules_optimal","Optimal vacuum every {cov} cleans",{cov:e}),optimal_one:t=>t("v4_room_schedules_optimal_one","Optimal vacuum every clean"),heavy:(t,o,e)=>t("v4_room_schedules_heavy","Heavy duty vacuum every {cov} cleans",{cov:e}),heavy_one:t=>t("v4_room_schedules_heavy_one","Heavy duty vacuum every clean"),mop_quick:(t,o,e)=>t("v4_room_schedules_mop_quick","Mop every {mop} cleans \xB7 Quick vacuum every {cov} cleans",{mop:o,cov:e}),mop_quick_one_mop:(t,o,e)=>t("v4_room_schedules_mop_quick_one_mop","Mop every clean \xB7 Quick vacuum every {cov} cleans",{cov:e}),mop_quick_one_cov:(t,o)=>t("v4_room_schedules_mop_quick_one_cov","Mop every {mop} cleans \xB7 Quick vacuum every clean",{mop:o}),mop_quick_one_both:t=>t("v4_room_schedules_mop_quick_one_both","Mop every clean \xB7 Quick vacuum every clean"),mop_optimal:(t,o,e)=>t("v4_room_schedules_mop_optimal","Mop every {mop} cleans \xB7 Optimal vacuum every {cov} cleans",{mop:o,cov:e}),mop_optimal_one_mop:(t,o,e)=>t("v4_room_schedules_mop_optimal_one_mop","Mop every clean \xB7 Optimal vacuum every {cov} cleans",{cov:e}),mop_optimal_one_cov:(t,o)=>t("v4_room_schedules_mop_optimal_one_cov","Mop every {mop} cleans \xB7 Optimal vacuum every clean",{mop:o}),mop_optimal_one_both:t=>t("v4_room_schedules_mop_optimal_one_both","Mop every clean \xB7 Optimal vacuum every clean"),mop_heavy:(t,o,e)=>t("v4_room_schedules_mop_heavy","Mop every {mop} cleans \xB7 Heavy duty vacuum every {cov} cleans",{mop:o,cov:e}),mop_heavy_one_mop:(t,o,e)=>t("v4_room_schedules_mop_heavy_one_mop","Mop every clean \xB7 Heavy duty vacuum every {cov} cleans",{cov:e}),mop_heavy_one_cov:(t,o)=>t("v4_room_schedules_mop_heavy_one_cov","Mop every {mop} cleans \xB7 Heavy duty vacuum every clean",{mop:o}),mop_heavy_one_both:t=>t("v4_room_schedules_mop_heavy_one_both","Mop every clean \xB7 Heavy duty vacuum every clean")},It=(t,o,e)=>{let a=e?.mopEveryN??null,s=e?.coverageEveryN??null;if(a===null&&s===null)return null;let n=e?.periodicCoverageSetting,r=n==="quick"?"quick":n==="heavy_duty"?"heavy":"optimal",d=a===null?`${r}${s===1?"_one":""}`:s===null?`mop${a===1?"_one":""}`:`mop_${r}${a===1&&s===1?"_one_both":a===1?"_one_mop":s===1?"_one_cov":""}`,c=pa[d];return c?c(t,a===null?"":T(o,a),s===null?"":T(o,s)):null};var X=class{constructor(o,e,a){this.host=o;this.root=e;this.launcher=a;this.open=!1;this.#a=!1;this.keydown=o=>{if(!this.open)return;if(o.key==="Escape"){o.preventDefault(),this.close(!0);return}let e=[...this.host.renderRoot.querySelectorAll(`${this.root} [role^=menuitem]`)],a=e.indexOf(o.composedPath()[0]),s=o.key==="ArrowDown"?a+1:o.key==="ArrowUp"?a-1:o.key==="Home"?0:o.key==="End"?e.length-1:null;s===null||a<0||!e.length||(o.preventDefault(),e[(s+e.length)%e.length]?.focus())};this.focusout=o=>{let e=o.relatedTarget;e&&!o.currentTarget.contains(e)&&this.#o(!1)};this.#t=o=>{let e=this.host.renderRoot.querySelector(this.root);this.open&&e&&!o.composedPath().includes(e)&&this.#o(!1)};o.addController(this)}hostConnected(){window.addEventListener("pointerdown",this.#t,!0)}hostDisconnected(){window.removeEventListener("pointerdown",this.#t,!0)}hostUpdated(){this.#a&&(this.#a=!1,this.host.renderRoot.querySelector(`${this.root} [role^=menuitem]`)?.focus())}#a;#o(o){o!==this.open&&(this.open=o,this.#a=o,this.host.requestUpdate())}toggle(){this.#o(!this.open)}close(o){this.#o(!1),o&&this.host.renderRoot.querySelector(`${this.root} ${this.launcher}`)?.focus()}#t};var je=class extends H{constructor(){super(...arguments);this.state=W();this.#t=new X(this,".more","> button")}static{this.properties={state:{attribute:!1},localize:{attribute:!1}}}static{this.styles=[D,q,O,M` :host{display:contents;}.more{position:relative;margin-inline-start:auto;}.more>.ms-btn{transition:none;}.reason{flex-basis:100%;margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);text-align:end;}.menu{position:absolute;z-index:18;inset-block-start:calc(100% + var(--ms-space-1));inset-inline-end:0;display:grid;min-inline-size:14rem;padding:var(--ms-space-1);}.menu .ms-row{justify-content:flex-start;inline-size:100%;}.menu .reason{padding:var(--ms-space-1) var(--ms-space-3);text-align:start;}`]}#a(e,a,s){return I(this.localize,e,a,s)}#o(e,a=this){a.dispatchEvent(new CustomEvent(V,{detail:e,bubbles:!0,composed:!0}))}#t;willUpdate(e){e.has("state")&&this.state.planView!=="edit"&&(this.#t.open=!1)}#e(){let{command:e,pendingAction:a,planDraft:s}=this.state;return a==="save-plan"?this.#a("v4_reason_plan_saving","Waiting for Home Assistant to save the plan."):s.dirty?this.#a("v4_delete_plan_unsaved","Can't delete this plan until you save or cancel your changes."):e==="pending"?this.#a("v4_reason_robot_operation_waiting","Waiting for the robot to finish what it's doing."):null}#n(e){if(this.#e())return;let a=e.currentTarget.closest(".more")?.querySelector("button");this.#t.close(!1),this.#o({type:"open-dialog",dialog:"confirmDeletePlan"},a??this)}render(){let{planView:e,planDraft:a,pendingAction:s}=this.state;if(e==="run"){let r=s==="save-plan"?this.#a("v4_reason_plan_saving","Waiting for Home Assistant to save the plan."):s==="run-plan"?this.#a("v4_reason_run_plan_checking","Waiting for Home Assistant to check the next run."):null;return i`
        <button
          class="ms-btn ms-btn--secondary"
          type="button"
          aria-label=${this.#a("v4_edit_plan_named","Edit {plan}",{plan:a.name})}
          aria-disabled=${r?"true":l}
          aria-describedby=${r?"edit-reason":l}
          @click=${()=>{r||this.#o({type:"set-plan-view",view:"edit"})}}
        >${this.#a("v4_edit","Edit")}</button>
        ${r?i`<p class="reason" id="edit-reason">${r}</p>`:l}
      `}if(!ne(this.state,"confirmDeletePlan"))return l;let n=this.#e();return i`
      <div class="more" @keydown=${this.#t.keydown} @focusout=${this.#t.focusout}>
        <button
          class="ms-btn ms-btn--icon"
          type="button"
          aria-label=${this.#a("v4_more_actions","More actions")}
          aria-haspopup="menu"
          aria-expanded=${String(this.#t.open)}
          data-dialog-launcher="confirmDeletePlan"
          @click=${()=>this.#t.toggle()}
        >${y(ke)}</button>
        ${this.#t.open?i`
          <div class="menu ms-surface ms-surface--overlay" @mousedown=${r=>r.preventDefault()}>
            <div role="menu" aria-label=${this.#a("v4_more_actions","More actions")}><button
              class="ms-row ms-row--menu"
              type="button"
              role="menuitem"
              tabindex="-1"
              aria-disabled=${n?"true":l}
              aria-describedby=${n?"delete-reason":l}
              @click=${this.#n}
            >${this.#a("plan_delete","Delete")}</button></div>
            ${n?i`<p class="reason" id="delete-reason">${n}</p>`:l}
          </div>
        `:l}
      </div>
    `}};customElements.get(ve)||customElements.define(ve,je);var ua=(t,o,e)=>i`${t.planView==="run"?i`<bdi>${o}</bdi>`:o}${t.planDraft.dirty?i` <span class="ms-chip">${e("v4_plan_unsaved","Unsaved changes")}</span>`:l}`,zt=re(ve),ha=(t,o,e)=>ie`<${zt}
  .state=${t}
  .localize=${o}
  @matic-workspace-intent=${e}
></${zt}>`,Lt=(t,o,e,a)=>{let s=a?.room;if(s===void 0)return t(o,e,a);let[n,r]=t(o,e,{...a,room:"\0"}).split("\0");return i`${n}<bdi>${s}</bdi>${r}`},Fe=(t,o,e,a)=>{let s=e?o.jump:void 0;return i`${Lt(t,o.reasonKey??"",o.reason??"",o.reasonPlaceholders)}${s?i` <button
    class="ms-btn action-jump"
    type="button"
    @click=${()=>a({type:"set-plan-view",view:"edit",roomId:s.roomId})}
  >${Lt(t,s.labelKey,s.label,s.labelPlaceholders)}</button>`:l}`},va=(t,o,e,a)=>{let s=t.pendingAction==="save-plan",n=o?.id==="save-plan"?"primary-reason":"cancel-reason";return i`
    <button
      class="ms-btn ms-btn--block ms-btn--lg ms-btn--secondary"
      type="button"
      data-dialog-launcher="discardDraft"
      aria-disabled=${s?"true":l}
      aria-describedby=${s?n:l}
      @click=${r=>{s||a(t.planDraft.id?{type:"set-plan-view",view:"run"}:{type:"open-workflow",workflow:"plans"},r.currentTarget)}}
    >${e("v4_cancel","Cancel")}</button>
    ${s&&n==="cancel-reason"?i`<p class="action-reason" id=${n}>${e("v4_reason_plan_saving","Waiting for Home Assistant to save the plan.")}</p>`:l}
    ${o?l:i`<p class="action-summary">${e("v4_plan_save_after_work","You can save when the robot finishes.")}</p>`}
  `},ga=(t,o,e)=>i`
    <button
      class="ms-btn ms-btn--block ms-btn--lg ms-btn--secondary"
      type="button"
      data-dialog-launcher="discardDraft"
      @click=${a=>e(Nt(t),a.currentTarget)}
    >${o("v4_cancel","Cancel")}</button>
  `,Nt=t=>t.areaDraft.id!==null?{type:"select-area",areaId:t.areaDraft.id,workflow:"areaReview"}:{type:"open-workflow",workflow:"areas"},_a=(t,o,e)=>{let a=e.querySelector(J)?.shadowRoot;if(t.workflow==="draw"&&o.workflow==="areaReview")return t.areaDraft.id!==null?e.querySelector("[data-redraw]")??a?.querySelector("[data-redraw]"):null;if(o.workflow==="areas"){let r=t.areaDraft.id;return r&&a?.querySelector(`[data-area-row="${CSS.escape(r)}"]`)||a?.querySelector("[data-area-new]")}if(t.workflow==="draw")return null;let s=a?.querySelector(B)?.shadowRoot;if(o.workflow==="plan"&&o.planView==="edit"&&o.expandedRoom)return s?.querySelector(`[data-room-disclosure="${CSS.escape(o.expandedRoom)}"]`);if(o.workflow==="plan"&&t.planView==="edit")return e.querySelector(ve)?.shadowRoot?.querySelector("button");let n=t.selection.planId;return o.workflow==="plans"&&n?s?.querySelector(`[data-plan-row="${CSS.escape(n)}"]`):null},ba=(t,o,e,a)=>{let s=_a(t,o,e);return a(s)?(s.scrollIntoView({block:"nearest"}),s.focus({preventScroll:!0}),!0):!1};var fa=(t,o)=>qe({...t,workflow:"plan",planView:"run",selection:{...t.selection,planId:o.id},planDraft:we(o)}),ya=(t,o)=>qe({...t,...tt(t,o.id),workflow:"areaReview"}),$a={label:"",kind:"primary",enabled:!1,id:"check-area",reason:"Can't clean this area until you check it.",reasonKey:"v4_reason_check_area"},At=(t,o,e,a,s,n,r,d)=>{let{t:c,held:m}=t,h=!m&&n?.id===r&&n.enabled,p=m||h?null:n,[u="",v=""]=a.split("\0");return i`<button
    class="ms-row ms-row--card shortcut"
    type="button"
    data-launcher=${`run:${o.kind}:${o.id}`}
    aria-disabled=${h?l:"true"}
    aria-describedby=${m?"home-reason":l}
    @click=${()=>{h&&t.run(o)}}
  >
    <span class="ms-row__lead">${y(vt)}</span>
    <span class="ms-row__body">
      <strong class="card-title"><span class="card-name">${u}<bdi>${e}</bdi>${v}</span>${d}</strong>
      ${s}
      ${p?.reason?i`<span class="card-lines"><span class="line" data-tone="warning">${y(P)}${Fe(c,p,!1,t.emit)}</span></span>`:l}
    </span>
  </button>`},wa=(t,o,e)=>{let{t:a,state:s}=t,n=fa(s,e),r=e.enabled?te(a,s.locale,e.nextRunPreview?.rooms??[]):[];return At(t,o,e.name,a("v4_run_named_plan","Run {plan}",{plan:"\0"}),i`<small>${Re(a,s.locale,e)}</small>${r.length?i`<span class="card-lines">${r.map(d=>i`<span class="line">${y(ee)}${d}</span>`)}</span>`:l}`,"label"in n?n:null,"run-plan",e.enabled?l:i`<span class="ms-chip">${a("v4_paused","Paused")}</span>`)},ka=(t,o,e)=>{let{t:a,state:s}=t,n=ya(s,e);return At(t,o,e.name,a("v4_clean_named_area","Clean {area}",{area:"\0"}),i`<small>${L(a,e)}</small>`,"label"in n?n.id==="save-area"?$a:n:null,"run-area",l)},xa=t=>{let{state:o,t:e}=t,a=o.resources.plans.value?.plans??[],s=o.resources.areas.value?.areas??[],n=o.homePins.pins.flatMap(r=>{if(r.kind==="plan"){let c=a.find(m=>m.id===r.id);return c?[wa(t,r,c)]:[]}let d=s.find(c=>c.id===r.id);return d?[ka(t,r,d)]:[]});return!n.length&&o.homePins.status!=="error"?l:i`${n}${o.homePins.status==="error"?i`<p class="pins-error">${e("v4_shortcuts_unavailable","Home Assistant couldn't load your home shortcuts.")} <button
    class="ms-btn ms-btn--secondary"
    type="button"
    @click=${()=>t.emit({type:"reload-home-pins"})}
  >${e("v4_retry","Try again")}</button></p>`:l}`},ze=(t,o,e,a)=>{let{status:s,pins:n}=o.homePins;if(s==="unavailable")return l;let r=n.some(c=>c.kind===e.kind&&c.id===e.id),d=s==="ready"?null:s==="error"?t("v4_reason_shortcuts_unavailable","Can't change this until you choose Try again on the home screen."):t("v4_reason_shortcuts_loading","Waiting for Home Assistant to load your home shortcuts.");return i`
    <div class="switch-row">
      <span class="switch-copy">
        <span id="pin-label">${t("v4_show_on_home","Show on home")}</span>
        <small id="pin-hint">${e.kind==="plan"?t("v4_show_plan_on_home_hint","Adds a one-tap button for this plan to the Matic Map home screen."):t("v4_show_area_on_home_hint","Adds a one-tap button for this area to the Matic Map home screen.")}</small>
      </span>
      <button
        class="ms-switch"
        type="button"
        role="switch"
        aria-checked=${String(r)}
        aria-labelledby="pin-label"
        aria-describedby=${d?"pin-hint pin-reason":"pin-hint"}
        aria-disabled=${d?"true":l}
        @click=${()=>{d||a({type:"set-home-pin",pin:e,pinned:!r})}}
      ></button>
    </div>
    ${d?i`<p class="reason" id="pin-reason">${d}</p>`:l}
  `};var Wt={ATTRIBUTE:1,CHILD:2,PROPERTY:3,BOOLEAN_ATTRIBUTE:4,EVENT:5,ELEMENT:6},Ht=t=>(...o)=>({_$litDirective$:t,values:o}),Le=class{constructor(o){}get _$AU(){return this._$AM._$AU}_$AT(o,e,a){this._$Ct=o,this._$AM=e,this._$Ci=a}_$AS(o,e){return this.update(o,e)}update(o,e){return this.render(...e)}};var{I:Sa}=ct,Dt=t=>t;var qt=()=>document.createComment(""),ce=(t,o,e)=>{let a=t._$AA.parentNode,s=o===void 0?t._$AB:o._$AA;if(e===void 0){let n=a.insertBefore(qt(),s),r=a.insertBefore(qt(),s);e=new Sa(n,r,t,t.options)}else{let n=e._$AB.nextSibling,r=e._$AM,d=r!==t;if(d){let c;e._$AQ?.(t),e._$AM=t,e._$AP!==void 0&&(c=t._$AU)!==r._$AU&&e._$AP(c)}if(n!==s||d){let c=e._$AA;for(;c!==n;){let m=Dt(c).nextSibling;Dt(a).insertBefore(c,s),c=m}}}return e},Y=(t,o,e=t)=>(t._$AI(o,e),t),Ra={},Ot=(t,o=Ra)=>t._$AH=o,Vt=t=>t._$AH,Ne=t=>{t._$AR(),t._$AA.remove()};var Bt=(t,o,e)=>{let a=new Map;for(let s=o;s<=e;s++)a.set(t[s],s);return a},jt=Ht(class extends Le{constructor(t){if(super(t),t.type!==Wt.CHILD)throw Error("repeat() can only be used in text expressions")}dt(t,o,e){let a;e===void 0?e=o:o!==void 0&&(a=o);let s=[],n=[],r=0;for(let d of t)s[r]=a?a(d,r):r,n[r]=e(d,r),r++;return{values:n,keys:s}}render(t,o,e){return this.dt(t,o,e).values}update(t,[o,e,a]){let s=Vt(t),{values:n,keys:r}=this.dt(o,e,a);if(!Array.isArray(s))return this.ut=r,n;let d=this.ut??=[],c=[],m,h,p=0,u=s.length-1,v=0,g=n.length-1;for(;p<=u&&v<=g;)if(s[p]===null)p++;else if(s[u]===null)u--;else if(d[p]===r[v])c[v]=Y(s[p],n[v]),p++,v++;else if(d[u]===r[g])c[g]=Y(s[u],n[g]),u--,g--;else if(d[p]===r[g])c[g]=Y(s[p],n[g]),ce(t,c[g+1],s[p]),p++,g--;else if(d[u]===r[v])c[v]=Y(s[u],n[v]),ce(t,s[p],s[u]),u--,v++;else if(m===void 0&&(m=Bt(r,v,g),h=Bt(d,p,u)),m.has(d[p]))if(m.has(d[u])){let f=h.get(r[v]),_=f!==void 0?s[f]:null;if(_===null){let b=ce(t,s[p]);Y(b,n[v]),c[v]=b}else c[v]=Y(_,n[v]),ce(t,s[p],_),s[f]=null;v++}else Ne(s[u]),u--;else Ne(s[p]),p++;for(;v<=g;){let f=ce(t,c[g+1]);Y(f,n[v]),c[v++]=f}for(;p<=u;){let f=s[p++];f!==null&&Ne(f)}return this.ut=r,Ot(t,c),lt}});var Ca=["mop_progress_unverified","coverage_progress_unverified","identity_changed","room_not_on_current_map","shared_schedule_unavailable","invalid_cadence_policy","coverage_requires_vacuum"],Ke=class extends H{constructor(){super(...arguments);this._moved="";this.#a=null;this.#o=new Map;this.#t=new X(this,".room-more","> button");this.state=W();this.#e=(e,a,s)=>I(this.localize,e,a,s)}static{this.styles=[D,q,O,F,Ee,M` :host{display:block;}.plain{display:grid;gap:var(--ms-space-2);margin:0;padding:0;list-style:none;}.plan-row .ms-row__body{display:grid;gap:0.125rem;}.plan-row .plan-title{display:flex;gap:var(--ms-space-1) var(--ms-space-2);align-items:center;min-inline-size:0;}.plan-row .plan-title bdi{overflow:hidden;min-inline-size:0;text-overflow:ellipsis;white-space:nowrap;}.plan-row .plan-title .ms-chip{flex:none;}.chip-default{border-color:transparent;background:color-mix(in srgb,var(--ms-accent) 12%,var(--ms-surface-card));}.chip-attention{border-color:transparent;background:color-mix(in srgb,var(--ms-danger) 12%,var(--ms-surface-card));}.lines{display:grid;gap:0.125rem;margin:0;color:var(--ms-text);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.line{display:flex;gap:var(--ms-space-1);align-items:flex-start;margin:0;color:var(--ms-text);}.line .ms-icon{inline-size:1rem;block-size:1rem;color:var(--ms-resolved-indicator,var(--ms-accent));}.line[data-tone="warning"] .ms-icon{color:var(--ms-warning);}.plan-row .ms-row__trail:dir(rtl) .ms-icon{scale:-1 1;}.empty-card{display:grid;gap:var(--ms-space-2);padding:var(--ms-space-4);border:1px solid var(--ms-line);border-radius:var(--ms-radius-md);}.empty-card h3{margin:0;font-size:var(--ms-t-md);}.empty-card p{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-md);line-height:var(--ms-lh-normal);}.empty-card .ms-btn{justify-self:start;}.quiet{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.heading{margin:var(--ms-space-4) 0 var(--ms-space-2);color:var(--ms-text-quiet);font-size:var(--ms-t-md);font-weight:var(--ms-w-bold);line-height:var(--ms-lh-tight);}.summary{margin:0 0 var(--ms-space-2);color:var(--ms-text-quiet);font-size:var(--ms-t-md);line-height:var(--ms-lh-snug);}.run-list{display:grid;margin:0 0 var(--ms-space-3);padding:0;list-style:none;}.run-row{display:flex;gap:var(--ms-space-3);align-items:flex-start;padding-block:var(--ms-space-2);border-block-end:1px solid var(--ms-line);}.run-row:last-child{border-block-end:0;}.run-row[data-break]{margin-block-start:var(--ms-space-3);padding-block-start:var(--ms-space-3);border-block-start:2px dashed var(--ms-line-strong);}.row-lines{display:grid;flex:1;gap:0.125rem;min-inline-size:0;}.row-lines bdi{overflow:hidden;font-weight:var(--ms-w-bold);text-overflow:ellipsis;white-space:nowrap;}.row-lines small{color:color-mix(in srgb,var(--ms-text) 78%,var(--ms-local,var(--ms-surface-card)));font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.row-lines .ms-chip{justify-self:start;}.pos-badge{display:grid;flex:none;place-items:center;inline-size:1.5rem;block-size:1.5rem;border-radius:50%;background:color-mix(in srgb,var(--ms-accent) 12%,var(--ms-surface-card));font-size:var(--ms-t-xs);font-weight:var(--ms-w-bold);font-variant-numeric:tabular-nums;}.problem{margin:0 0 var(--ms-space-2);padding:var(--ms-space-3);border-inline-start:3px solid var(--ms-danger);border-radius:var(--ms-radius-md);background:color-mix(in srgb,var(--ms-danger) 12%,var(--ms-surface-card));font-size:var(--ms-t-sm);line-height:var(--ms-lh-snug);}.switch-row{display:flex;gap:var(--ms-space-3);align-items:center;min-block-size:var(--ms-control);}.pin-setting{margin-block-start:var(--ms-space-3);}.pin-setting:empty{display:none;}.switch-copy{display:grid;flex:1;gap:0.125rem;min-inline-size:0;font-size:var(--ms-t-md);}.switch-copy small,.reason{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.sr-only{position:absolute;overflow:hidden;inline-size:1px;block-size:1px;margin:-1px;padding:0;border:0;clip-path:inset(50%);white-space:nowrap;}.edit{display:grid;gap:var(--ms-space-3);}.order{display:grid;gap:var(--ms-space-1);margin:0;padding:0;border:0;font-size:var(--ms-t-sm);}.order .ms-segment{padding:0;}.order .ms-btn{flex:1;}.list-header{display:flex;align-items:baseline;justify-content:space-between;gap:var(--ms-space-2);}.list-header .heading{margin:0;}.list-header small{color:var(--ms-text-quiet);font-size:var(--ms-t-xs);}.edit-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;padding:0;}.edit-row:not([data-selected]){--ms-local:var(--ms-surface-card);}.edit-check{display:grid;place-items:center;inline-size:var(--ms-control);block-size:var(--ms-control);cursor:pointer;}.edit-check input{inline-size:1.2rem;block-size:1.2rem;margin:0;accent-color:var(--ms-resolved-indicator,var(--ms-accent));cursor:pointer;}.edit-disclosure{display:flex;gap:var(--ms-space-2);align-items:center;min-inline-size:0;min-block-size:var(--ms-control);padding:var(--ms-space-2) var(--ms-space-1);border:0;border-radius:var(--ms-radius-sm);color:inherit;background:transparent;font:inherit;text-align:start;cursor:pointer;}.edit-disclosure:focus-visible{outline:2px solid var(--ms-resolved-indicator,var(--ms-accent));outline-offset:-2px;}.edit-disclosure>.ms-icon{flex:none;transition:rotate 120ms;}.edit-disclosure[aria-expanded="true"]>.ms-icon{rotate:90deg;}.edit-disclosure:dir(rtl)>.ms-icon{scale:-1 1;}.edit-disclosure[aria-expanded="true"]:dir(rtl)>.ms-icon{rotate:-90deg;}.edit-name{padding-inline:var(--ms-space-1);}.edit-moves{display:flex;}.row-expanded{display:grid;grid-column:1 / -1;gap:var(--ms-space-2);padding:var(--ms-space-3);border-block-start:1px solid var(--ms-line);}.run-end{display:grid;gap:var(--ms-space-2);}.run-end>summary{min-block-size:var(--ms-control);align-content:center;font-weight:var(--ms-w-bold);cursor:pointer;}.threshold{display:grid;gap:var(--ms-space-1);font-size:var(--ms-t-md);}.threshold input{inline-size:100%;min-block-size:var(--ms-control-sm);accent-color:var(--ms-resolved-indicator,var(--ms-accent));}.subtle{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.split{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--ms-space-2);}.schedule{display:grid;gap:var(--ms-space-3);min-inline-size:0;margin-block-start:var(--ms-space-2);}.schedule-head{display:flex;align-items:center;gap:var(--ms-space-2);}.schedule-head h3{flex:1;margin:0;font-size:var(--ms-t-md);font-weight:var(--ms-w-bold);}.sched-row{display:grid;gap:var(--ms-space-1);justify-items:start;min-inline-size:0;}.sched-label{font-size:var(--ms-t-md);font-weight:var(--ms-w-medium);}.sched-controls{display:flex;flex-wrap:wrap;gap:var(--ms-space-3);align-items:center;}.sched-level{flex:none;inline-size:9rem;block-size:var(--ms-control);font-size:var(--ms-t-md);}.sched-status{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.sched-reason{display:flex;gap:var(--ms-space-1);align-items:flex-start;color:var(--ms-text);}.sched-reason .ms-icon{flex:none;inline-size:1rem;block-size:1rem;color:var(--ms-warning);}.sched-off,.sched-row>.ms-btn{justify-self:start;}.room-more{position:relative;}.room-more .menu{position:absolute;z-index:18;inset-block-start:calc(100% + var(--ms-space-1));inset-inline-end:0;display:grid;min-inline-size:14rem;padding:var(--ms-space-1);}.room-more .menu .ms-row{justify-content:flex-start;inline-size:100%;}.room-more .reason{padding:var(--ms-space-1) var(--ms-space-3);}.advanced>summary{display:flex;gap:var(--ms-space-2);align-items:center;min-block-size:var(--ms-control);font-weight:var(--ms-w-medium);list-style:none;cursor:pointer;}.advanced>summary::-webkit-details-marker{display:none;}.advanced>summary .ms-icon{inline-size:1.25rem;block-size:1.25rem;}.advanced[open]>summary .ms-icon{rotate:90deg;}.advanced>summary:dir(rtl) .ms-icon{scale:-1 1;}.advanced[open]>summary:dir(rtl) .ms-icon{rotate:-90deg;}.advanced>summary:focus-visible{outline:2px solid var(--ms-resolved-indicator,var(--ms-accent));outline-offset:2px;border-radius:var(--ms-radius-xs);}.scope{display:grid;margin:0 0 var(--ms-space-2);padding:0;border:0;}.scope legend{padding:0;font-size:var(--ms-t-sm);font-weight:var(--ms-w-bold);}.scope-row{display:flex;gap:var(--ms-space-3);align-items:center;min-block-size:var(--ms-control);font-size:var(--ms-t-md);cursor:pointer;}.scope-row input{flex:none;inline-size:1.2rem;block-size:1.2rem;margin:0;accent-color:var(--ms-resolved-indicator,var(--ms-accent));}.schedule-note{margin:0;color:var(--ms-text);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}@media (forced-colors:active){.row-expanded{forced-color-adjust:auto;color:CanvasText;background:Canvas;}.edit-row .row-lines small{color:inherit;}}@media (max-width:25rem){.split{grid-template-columns:1fr;}}`]}static{this.properties={state:{attribute:!1},localize:{attribute:!1},_moved:{state:!0}}}#a;#o;#t;#e;#n(e){this.dispatchEvent(new CustomEvent(V,{detail:e,bubbles:!0,composed:!0}))}#s(e){return T(this.state.locale,e)}#i(e){return e.length?i`<span class="lines">${e.map(a=>i`<span class="line">${y(ee)}<span>${a}</span></span>`)}</span>`:l}#d(e,a){let s=Re(this.#e,this.state.locale,e),n=ft(this.#e,this.state.locale,e),r=n===null?l:"blocked"in n?i`<span class="lines"><span class="line" data-tone="warning">${y(P)}<span>${n.blocked}</span></span></span>`:this.#i(n.due),d=this.#e("v4_plan_default_hint","Home Assistant's plan button and plan select run this plan.");return i`<li>
      <button
        class="ms-row ms-row--card plan-row"
        type="button"
        data-plan-row=${e.id}
        aria-describedby=${a?"default-hint":l}
        @click=${()=>this.#n({type:"select-plan",planId:e.id})}
      >
        <span class="ms-row__body">
          <strong class="plan-title"><bdi>${e.name}</bdi>${a?i`<span class="ms-chip chip-default" title=${d}>${this.#e("v4_plan_default","Default")}</span>`:l}${e.enabled?l:i`<span class="ms-chip">${this.#e("v4_paused","Paused")}</span>`}</strong>
          <small>${s}</small>
          ${r}
        </span>
        <span class="ms-row__trail">${y(j)}</span>
      </button>
      ${a?i`<span class="sr-only" id="default-hint">${d}</span>`:l}
    </li>`}#r(){let e=this.state.resources.plans.value,a=this.#e("v4_create_plan","Create a plan");if(!e?.plans.length)return i`<div class="empty-card">
        <h3>${this.#e("v4_no_plans","No plans yet")}</h3>
        <p>${this.#e("v4_no_plans_hint","Save a plan to repeat a set of rooms.")}</p>
        <button class="ms-btn ms-btn--primary" type="button" @click=${()=>this.#n({type:"select-plan",planId:null})}>${a}</button>
      </div>`;let s=[...e.plans].sort((n,r)=>+(r.id===e.selectedPlan)-+(n.id===e.selectedPlan));return i`<ul class="plain">
      ${s.map(n=>this.#d(n,n.id===e.selectedPlan))}
      <li><button class="ms-row ms-row--card" type="button" @click=${()=>this.#n({type:"select-plan",planId:null})}>
        <span class="ms-row__lead">${y(K)}</span>
        <span class="ms-row__body"><strong>${a}</strong></span>
      </button></li>
    </ul>`}#m(){let e=this.state;return e.pendingAction==="save-plan"?this.#e("v4_reason_plan_saving","Waiting for Home Assistant to save the plan."):e.pendingAction==="run-plan"?this.#e("v4_reason_run_plan_checking","Waiting for Home Assistant to check the next run."):Z(e)?this.#e("v4_reason_plan_switch_busy","Can't change this until the robot finishes."):!e.host.connected||!e.host.robotConnected?this.#e("v4_reason_plan_switch_offline","Waiting for Home Assistant to reach the robot again."):at(e)?null:this.#e("v4_reason_save_plan_map","Waiting for the map to be ready.")}#p(){let e=this.state.planDraft.enabled,a=this.#m();return i`
      <div class="switch-row">
        <span class="switch-copy">
          <span id="enabled-label">${this.#e("v4_plan_can_run","Plan enabled")}</span>
          <small id="enabled-hint">${this.#e("v4_plan_can_run_on","When it's on, this plan can run from here, from automations and from Home Assistant actions.")}</small>
        </span>
        <button
          class="ms-switch"
          type="button"
          role="switch"
          aria-checked=${String(e)}
          aria-labelledby="enabled-label"
          aria-describedby=${a?"enabled-hint enabled-reason":"enabled-hint"}
          aria-disabled=${a?"true":l}
          @click=${()=>{a||this.#n({type:"set-plan-enabled",enabled:!e})}}
        ></button>
      </div>
      ${a?i`<p class="reason" id="enabled-reason">${a}</p>`:l}
    `}#u(e,a,s,n={}){return i`<li class="run-row" ?data-break=${n.part!==void 0}>
      ${n.part===void 0?l:i`<span class="sr-only">${this.#e("v4_part_break","Part {number} starts here; the robot may stop at the dock first",{number:this.#s(n.part)})}</span>`}
      ${s===null?l:i`<span class="pos-badge" aria-hidden="true">${this.#s(s)}</span>`}
      <span class="row-lines">
        <bdi>${e}</bdi>
        <small>${a}</small>
        ${n.blocked?i`<span class="ms-chip chip-attention">${this.#e("v4_needs_attention","Needs attention")}</span>`:l}
        ${n.area?i`<span class="ms-chip">${this.#e("v4_custom_area_chip","Custom area")}</span>`:l}
      </span>
    </li>`}#g(){let e=this.state,a=e.planDraft,s=e.resources.plans.value,n=s?.plans.find(R=>R.id===a.id);if(!s||!n)return l;let r=n.nextRunPreview,d=r?.blocker??null,c=!a.enabled,m=!c&&!!(r&&!d&&/^[0-9a-f]{64}$/u.test(r.previewToken??"")),h=n.runBehavior==="ordered",p=m&&r?r.rooms:[],u=m&&r?r.entries??p:[],v=u.length-p.length,g=!c&&d?it(e,n)?.jump.roomId??null:null,f=c||m||g||e.pendingAction==="save-plan"?null:d&&nt[d]||ot,_=m?p.length:n.rooms.length,b=m?n.nextRunEstimateSeconds:null,S=b===null?"":this.#s(Math.max(1,Math.round(b/60))),C=v?_?this.#e("v4_plan_summary_rooms_areas","Rooms: {rooms} \xB7 Custom areas: {areas}",{rooms:this.#s(_),areas:this.#s(v)}):v===1?this.#e("v4_plan_summary_areas_one","1 custom area"):this.#e("v4_plan_summary_areas","{count} custom areas",{count:this.#s(v)}):b===null?_===1?this.#e("v4_plan_summary_rooms_one","1 room"):this.#e("v4_plan_summary_rooms","{count} rooms",{count:this.#s(_)}):_===1?this.#e("v4_plan_summary_rooms_estimate_one","1 room \xB7 about {minutes} min",{minutes:S}):this.#e("v4_plan_summary_rooms_estimate","{count} rooms \xB7 about {minutes} min",{count:this.#s(_),minutes:S}),w=m&&r?r.missionBoundaries:[],z=m?u.map((R,A)=>{let ye=w.indexOf(A);return this.#u(R.name,L(this.#e,R),h?A+1:null,{...ye<0?{}:{part:ye+2},area:"areaId"in R})}):we(n).rooms.map(R=>this.#u(s.rooms.find(A=>A.roomId===R.roomId)?.name??R.roomId,L(this.#e,R),null,{blocked:R.roomId===g})),N=a.finishCurrentRoom?this.#e("v4_plan_summary_finish","When you press Stop, the robot finishes the current room if it's at least {percent}% done.",{percent:this.#s(a.finishCurrentRoomThreshold)}):a.returnToBase?this.#e("v4_plan_summary_return","Returns to the dock when finished"):null;return i`
      <p class="summary">${C}</p>
      ${this.#i(te(this.#e,e.locale,p))}
      <h3 class="heading">${c?this.#e("v4_plan_rooms_heading","Rooms in this plan"):e.resources.entry?.activePlan?this.#e("v4_next_run_after_active","After this run"):this.#e("v4_next_run_preview","Next run")}</h3>
      ${m&&!h?i`<p class="quiet">${this.#e("v4_plan_rotation_settings","Longest-waiting rooms first, checked again when you run the plan.")}</p>`:l}
      ${w.length?i`<p class="quiet">${v?this.#e("v4_plan_parts","The robot cleans this plan in {count} parts and may stop at the dock between parts.",{count:this.#s(w.length+1)}):this.#e("v4_room_parts","The robot cleans these rooms in {count} parts and may stop at the dock between parts.",{count:this.#s(w.length+1)})}</p>`:l}
      ${f?i`<p class="problem">${this.#e(f.reasonKey,f.reason)}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${()=>this.#n({type:"open-workflow",workflow:"plan"})}>${this.#e("v4_retry","Try again")}</button>`:l}
      ${m&&h?i`<ol class="run-list" role="list">${z}</ol>`:i`<ul class="run-list" role="list">${z}</ul>`}
      ${this.#p()}
      ${N?i`<p class="quiet">${N}</p>`:l}
      <div class="pin-setting">${ze(this.#e,e,{kind:"plan",id:n.id},R=>this.#n(R))}</div>
    `}willUpdate(e){e.has("state")&&(this.state.workflow!=="plan"||this.state.planView!=="edit")&&(this._moved="");let a=e.get("state");a&&(a.expandedRoom!==this.state.expandedRoom||this.state.planView!=="edit"||this.state.dialog||this.#c())&&(this.#t.open=!1),a&&(a.planDraft.id!==this.state.planDraft.id||a.workflow!==this.state.workflow||this.state.planView!=="edit")&&this.#o.clear()}updated(e){!this.#a||!e.has("state")||(this.renderRoot.querySelector(`[data-move="${CSS.escape(this.#a)}"]`)?.focus(),this.#a=null)}#c(){return this.state.pendingAction==="save-plan"?"edit-held":null}#l(e){this.#c()||this.#n({type:"patch-plan-draft",patch:e})}#h(e,a){this.#l({rooms:this.state.planDraft.rooms.map((s,n)=>n===e?{...s,...a}:s)})}#_(e,a,s,n){let r=[...this.state.planDraft.rooms],d=e+a;if(this.#c()||d<0||d>=r.length)return;let[c]=r.splice(e,1);c&&(r.splice(d,0,c),this.#a=n,this._moved=this.#e("v4_room_moved","{room} moved to position {position}",{room:s,position:this.#s(d+1)}),this.#n({type:"patch-plan-draft",patch:{rooms:r}}))}#v(e){return{disabled:e?"true":l,described:e??l}}#b(e,a,s,n,r,d){let c=`${e.roomId}:${n<0?"up":"down"}`,m=n<0?this.#e("move_room_up","Move {room} earlier",{room:s}):this.#e("move_room_down","Move {room} later",{room:s}),h=n<0?this.#e("v4_room_already_first","{room} is already first",{room:s}):this.#e("v4_room_already_last","{room} is already last",{room:s}),p=r?`${c}-end`:d;return i`<button
        class="ms-btn ms-btn--icon"
        type="button"
        data-move=${c}
        aria-label=${m}
        title=${r?h:m}
        aria-disabled=${r||d?"true":l}
        aria-describedby=${p??l}
        @click=${()=>{r||this.#_(a,n,s,c)}}
      >${y(n<0?ut:ht)}</button>
      ${r?i`<span class="sr-only" id=${`${c}-end`}>${h}</span>`:l}`}#y(e,a,s,n,r,d,c){let m=this.state.planDraft,h=s!==null&&this.state.expandedRoom===e,p=m.rooms.length-1,u=this.#v(c),v=s===null&&d,g=s?It(this.#e,this.state.locale,s.cadence):null,f=s?.cadenceReasons?.some(b=>Ca.includes(b)),_=!!s?.cadence?.mopEveryN;return i`<li class="ms-row edit-row" data-selected=${s?"true":l}>
      <label class="edit-check"><input
        type="checkbox"
        .checked=${s!==null}
        aria-label=${this.#e("v4_room_include_named","Include {room}",{room:a})}
        aria-disabled=${c||v?"true":l}
        aria-describedby=${c??(v?"room-limit":l)}
        @click=${b=>{(c||v)&&b.preventDefault()}}
        @change=${()=>this.#n({type:"toggle-room",roomId:e})}
      ></label>
      ${s?i`<button
          class="edit-disclosure"
          type="button"
          data-room-disclosure=${e}
          aria-expanded=${String(h)}
          aria-label=${this.#e("v4_room_settings_named","Settings for {room}",{room:a})}
          aria-disabled=${u.disabled}
          aria-describedby=${u.described}
          @click=${()=>{c||this.#n({type:"set-plan-view",view:"edit",roomId:h?null:e})}}
        >
          ${r?i`<span class="pos-badge" aria-hidden="true">${this.#s(n+1)}</span>`:l}
          <span class="row-lines">
            <bdi>${a}</bdi>
            <small>${L(this.#e,s)}</small>
            ${g?i`<small>${g}</small>`:l}
            ${f?i`<span class="ms-chip chip-attention">${this.#e("v4_needs_attention","Needs attention")}</span>`:l}
          </span>
          ${y(j)}
        </button>`:i`<span class="edit-name"><bdi>${a}</bdi></span>`}
      ${s&&r?i`<span class="edit-moves">
        ${this.#b(s,n,a,-1,n===0,c)}
        ${this.#b(s,n,a,1,n===p,c)}
      </span>`:i`<span></span>`}
      ${h&&s?i`<div class="row-expanded">
        <div class="split">
          <label class="field ms-field">${this.#e("v4_cleaning_system","Cleaning mode")}
            <select
              aria-label=${this.#e("v4_room_cleaning_system_named","Cleaning mode for {room}",{room:a})}
              aria-disabled=${u.disabled}
              aria-describedby=${[c,_?"mode-reason":null].filter(Boolean).join(" ")||l}
              .value=${s.cleaningMode}
              @change=${b=>{let S=b.currentTarget;c?S.value=s.cleaningMode:this.#h(n,{cleaningMode:S.value})}}
            >${ae.map(b=>i`<option value=${b} ?selected=${b===s.cleaningMode} ?disabled=${_&&b!=="vacuum"}>${se(this.#e,b)}</option>`)}</select>
          </label>
          <label class="field ms-field">${this.#e("vacuum_coverage","Vacuum coverage")}
            <select
              aria-label=${this.#e("v4_room_vacuum_coverage_named","Vacuum coverage for {room}",{room:a})}
              aria-disabled=${u.disabled}
              aria-describedby=${u.described}
              ?disabled=${s.cleaningMode==="mop"}
              .value=${s.coverageSetting}
              @change=${b=>{let S=b.currentTarget;c?S.value=s.coverageSetting:this.#h(n,{coverageSetting:S.value})}}
            >${G.map(b=>i`<option value=${b} ?selected=${b===s.coverageSetting}>${Q(this.#e,b)}</option>`)}</select>
          </label>
        </div>
        ${_?i`<p class="sched-status sched-reason" id="mode-reason">${y(P)}<span>${this.#e("v4_cadence_clear_mop_to_change_normal","Can't change the cleaning mode until the mop schedule is off.")}</span></p>`:l}
        ${s.cleaningMode==="vacuum"?l:i`<p class="subtle">${this.#e("v4_mop_coverage_hint","Vacuum coverage applies only when vacuuming. Use the robot's Double-pass mopping setting for an extra mop pass.")}</p>`}
        ${Mt({t:this.#e,state:this.state,intent:b=>this.#n(b),held:c,offLevel:this.#o.get(e)??null,setOffLevel:b=>{b?this.#o.set(e,b):this.#o.delete(e),this.requestUpdate()},menu:this.#t},s,n,a)}
      </div>`:l}
    </li>`}#f(e,a,s,n,r,d){let c=[s?`${e}-hint`:"",r??""].filter(Boolean).join(" ");return i`<div class="switch-row">
      <span class="switch-copy">
        <span id=${`${e}-label`}>${a}</span>
        ${s?i`<small id=${`${e}-hint`}>${s}</small>`:l}
      </span>
      <button
        class="ms-switch"
        type="button"
        role="switch"
        aria-checked=${String(n)}
        aria-labelledby=${`${e}-label`}
        aria-describedby=${c||l}
        aria-disabled=${r?"true":l}
        @click=${()=>{r||d(!n)}}
      ></button>
    </div>`}#$(){let e=this.state,a=e.planDraft,s=e.resources.plans.value;if(!s)return l;let n=this.#c(),r=this.#v(n),d=a.runBehavior==="ordered",c=a.rooms.length>=100,m=g=>s.rooms.find(f=>f.roomId===g)?.name??g,h=[...a.rooms.map((g,f)=>({roomId:g.roomId,room:g,index:f})),...s.rooms.filter(g=>!a.rooms.some(f=>f.roomId===g.roomId)).map(g=>({roomId:g.roomId,room:null,index:-1}))],p=a.finishCurrentRoomThreshold,u=this.#s(p),v=(g,f)=>i`<button
      class="ms-btn"
      type="button"
      aria-pressed=${String(a.runBehavior===g)}
      aria-disabled=${r.disabled}
      aria-describedby=${r.described}
      @click=${()=>this.#l({runBehavior:g})}
    >${f}</button>`;return i`<div class="edit">
      ${n?i`<p class="reason" id="edit-held">${this.#e("v4_reason_plan_saving","Waiting for Home Assistant to save the plan.")}</p>`:l}
      <label class="field ms-field">${this.#e("plan_name","Plan name")}
        <input
          maxlength="128"
          autocomplete="off"
          ?readonly=${!!n}
          aria-disabled=${r.disabled}
          aria-describedby=${r.described}
          .value=${a.name}
          @input=${g=>this.#l({name:g.currentTarget.value})}
        >
      </label>
      <div class="order" role="group" aria-labelledby="order-label">
        <span id="order-label">${this.#e("plan_run_behavior","Cleaning order")}</span>
        <div class="ms-segment">
          ${v("intelligent",this.#e("plan_intelligent","Intelligent rotation"))}
          ${v("ordered",this.#e("plan_ordered","Saved order"))}
        </div>
        <p class="quiet">${d?this.#e("v4_plan_order_ordered_hint","Top to bottom, as listed"):this.#e("v4_plan_order_intelligent_hint","Longest-waiting rooms first")}</p>
      </div>
      <div class="list-header">
        <h3 class="heading" id="edit-rooms">${this.#e("v4_rooms_heading","Rooms")}</h3>
        <small>${this.#e("v4_plan_rooms_selected","{selected} of {total} selected",{selected:this.#s(a.rooms.length),total:this.#s(s.rooms.length)})}</small>
      </div>
      ${c?i`<p class="reason" id="room-limit">${this.#e("v4_plan_room_limit","Can't add more rooms until you remove one; a plan holds up to {limit}.",{limit:this.#s(100)})}</p>`:l}
      <ul class="plain" role="list" aria-labelledby="edit-rooms">
        ${jt(h,g=>g.roomId,g=>this.#y(g.roomId,m(g.roomId),g.room,g.index,d,c,n))}
      </ul>
      <span class="sr-only" role="status">${this._moved}</span>
      <details class="run-end">
        <summary>${this.#e("v4_run_end_options","When a run ends")}</summary>
        ${this.#f("return-dock",this.#e("v4_plan_return_to_dock","Return to the dock when finished"),null,a.returnToBase,n,g=>this.#l({returnToBase:g}))}
        ${this.#f("finish-room",this.#e("v4_plan_finish_room","Finish the current room when you press Stop"),this.#e("v4_plan_finish_room_hint","Only if the room is at least {percent}% done; otherwise the robot stops right away.",{percent:u}),a.finishCurrentRoom,n,g=>this.#l({finishCurrentRoom:g}))}
        ${a.finishCurrentRoom?i`<div class="threshold">
          <span id="finish-threshold-label">${this.#e("v4_plan_finish_threshold","Finish if at least {percent}% done",{percent:u})}</span>
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            aria-labelledby="finish-threshold-label"
            aria-valuetext=${`${u}%`}
            aria-disabled=${r.disabled}
            aria-describedby=${r.described}
            .value=${String(p)}
            @input=${g=>{let f=g.currentTarget;n?f.value=String(p):this.#l({finishCurrentRoomThreshold:Number(f.value)})}}
          >
        </div>`:l}
      </details>
    </div>`}render(){let{workflow:e,planView:a}=this.state;return e==="plans"?this.#r():e!=="plan"?l:a==="run"?this.#g():this.#$()}};customElements.get(B)||customElements.define(B,Ke);var Ft=["mop_due","coverage_due"],Ae=(t,o)=>t.resources.plans.value?.rooms.find(e=>e.roomId===o)?.name??null,Kt=(t,o)=>o.flatMap(e=>{let a=Ae(t,e);return a===null?[]:[a]}),Ea=t=>Kt(t,t.selection.roomIds),Ta=(t,o)=>{let e=Ea(o);return e.length===0?null:t("v4_rooms_selected_names","{count} selected \xB7 {rooms}",{count:T(o.locale,e.length),rooms:le(o.locale,e)})},Pa=(t,o)=>{let e=He(o)?.preview,a=Kt(o,e?e.rooms.map(n=>n.roomId):o.selection.roomIds);if(a.length===0)return"";let s=a.length<=3?le(o.locale,a):le(o.locale,[...a.slice(0,2),t("v4_rooms_more","{count} more",{count:T(o.locale,a.length-2)})]);return t("v4_clean_rooms_summary","{rooms}, then back to the dock",{rooms:s})},Ma=(t,o,e,a)=>{let s=Ae(e,a)??Ae(o,a);if(s===null)return null;if(!De(o))return Z(o)?t("v4_rooms_busy","Can't change rooms until the robot finishes or stops."):t("v4_reason_clean_rooms_verification","Waiting for the map to be ready.");let n=o.selection.roomIds.includes(a),r=e.selection.roomIds.includes(a);return n===r?null:r?t("v4_room_added","{room} added",{room:s}):t("v4_room_removed","{room} removed",{room:s})},Ia=t=>t.currentTarget.value,Ue=class extends H{constructor(){super(...arguments);this.state=W();this._open=null;this.#a=(e,a,s)=>I(this.localize,e,a,s);this.#t=e=>{if(e.key!=="Escape"||this._open===null||bt(e)||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey)return;let a=e.composedPath(),n=this.getRootNode().host.getRootNode().host;if(!a.includes(n))return;let r=c=>c instanceof HTMLElement&&c.getRootNode()!==this.renderRoot&&(c.getAttribute("role")==="menu"||c.getAttribute("role")==="dialog"||c.getAttribute("aria-expanded")==="true");if(a.some(r))return;e.preventDefault();let d=this._open==="settings"?'[data-disclosure="settings"]':`[data-room-disclosure="${CSS.escape(this._open)}"]`;this._open=null,this.updateComplete.then(()=>this.renderRoot.querySelector(d)?.focus())}}static{this.properties={state:{attribute:!1},localize:{attribute:!1},_open:{state:!0}}}static{this.styles=[D,q,O,F,M` :host{display:block;min-inline-size:0;}.stack{display:grid;gap:var(--ms-space-3);}.description{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-sm);line-height:var(--ms-lh-normal);}.sr-only{position:absolute;overflow:hidden;inline-size:1px;block-size:1px;margin:-1px;padding:0;border:0;clip-path:inset(50%);white-space:nowrap;}.list-header{display:flex;align-items:center;gap:var(--ms-space-2);min-block-size:var(--ms-control-sm);}.list-header h3{flex:1;margin:0;}.list-header small{color:var(--ms-text-quiet);font-size:var(--ms-t-xs);}.limit{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}@media (any-pointer:coarse){.clear{min-block-size:var(--ms-control);min-inline-size:var(--ms-control);}}.settings-row{display:grid;padding:0;}.ms-disclosure{display:flex;gap:var(--ms-space-2);align-items:center;min-inline-size:0;min-block-size:var(--ms-control);padding:var(--ms-space-2) var(--ms-space-3);border:0;border-radius:var(--ms-radius-sm);color:inherit;background:transparent;font:inherit;font-size:var(--ms-t-md);font-weight:var(--ms-w-bold);text-align:start;cursor:pointer;}.ms-disclosure:focus-visible{outline:2px solid var(--ms-resolved-indicator,var(--ms-accent));outline-offset:-2px;}.ms-disclosure>span:first-child{flex:1;}.ms-disclosure__value{overflow:hidden;color:var(--ms-text-quiet);font-weight:var(--ms-w-regular);font-size:var(--ms-t-sm);text-overflow:ellipsis;white-space:nowrap;}.ms-disclosure>.ms-icon{flex:none;transition:rotate var(--ms-fast) var(--ms-ease);}.ms-disclosure[aria-expanded="true"]>.ms-icon{rotate:90deg;}.ms-disclosure:dir(rtl)>.ms-icon{scale:-1 1;}.ms-disclosure[aria-expanded="true"]:dir(rtl)>.ms-icon{rotate:-90deg;}.settings-body,.row-expanded{display:grid;gap:var(--ms-space-3);padding:var(--ms-space-3);border-block-start:1px solid var(--ms-line);}.settings-body .ms-field,.row-expanded .ms-field{color:color-mix(in srgb,var(--ms-text-quiet) 70%,var(--ms-text));}.split{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--ms-space-2);}@media (max-width:25rem){.split{grid-template-columns:1fr;}}.hint{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.switch-row{display:flex;gap:var(--ms-space-3);align-items:center;min-block-size:var(--ms-control);}.switch-copy{display:grid;flex:1;gap:0.125rem;min-inline-size:0;font-size:var(--ms-t-md);}.switch-copy small{color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.check-lines{display:grid;gap:var(--ms-space-2);}.line{display:flex;gap:var(--ms-space-2);align-items:flex-start;margin:0;font-size:var(--ms-t-sm);line-height:var(--ms-lh-snug);}.line .ms-icon{flex:none;inline-size:1.125rem;block-size:1.125rem;margin-block-start:0.0625rem;}.line[data-tone="warning"] .ms-icon{color:var(--ms-warning);}.line>span{flex:1;}.line .ms-btn{flex:none;}.room-list{display:grid;gap:var(--ms-space-2);}.room-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;padding:0;--ms-local:var(--ms-surface-card);}.room-row:has(.ms-check :checked){--ms-local:color-mix(in srgb,var(--ms-accent) 10%,var(--ms-surface-sunken));border-color:var(--ms-resolved-indicator,var(--ms-accent));}.ms-check{display:flex;gap:var(--ms-space-3);align-items:center;min-inline-size:0;min-block-size:var(--ms-control);padding:var(--ms-space-2) var(--ms-space-3);cursor:pointer;}.ms-check input{flex:none;inline-size:1.25rem;block-size:1.25rem;margin:0;accent-color:var(--ms-resolved-indicator,var(--ms-accent));cursor:pointer;}.ms-check input[aria-disabled="true"]{cursor:not-allowed;}.ms-check:has(input[aria-disabled="true"]) :is(bdi,small){color:var(--ms-text-disabled);}.row-lines{display:grid;flex:1;gap:0.125rem;min-inline-size:0;}.row-lines bdi{overflow:hidden;font-weight:var(--ms-w-bold);text-overflow:ellipsis;white-space:nowrap;}.row-lines small{color:color-mix(in srgb,var(--ms-text) 78%,var(--ms-local));font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.problem-line{display:flex;gap:var(--ms-space-1);align-items:flex-start;color:var(--ms-text);}.problem-line .ms-icon{flex:none;inline-size:1rem;block-size:1rem;color:var(--ms-warning);}.room-settings{margin-inline-end:var(--ms-space-1);}.row-expanded{grid-column:1 / -1;}@media (forced-colors:active){.room-row:has(.ms-check :checked){forced-color-adjust:none;color:HighlightText;background:Highlight;border-color:Highlight;}.room-row:has(.ms-check :checked) .row-lines small{color:HighlightText;}.room-row:has(.ms-check :checked) input,.room-row:has(.ms-check :checked) .room-settings{forced-color-adjust:auto;}.line .ms-icon,.problem-line .ms-icon{color:CanvasText;}}@media (prefers-reduced-motion:reduce){.ms-disclosure>.ms-icon{transition:none;}}`]}#a;#o(e){this.dispatchEvent(new CustomEvent(V,{detail:e,bubbles:!0,composed:!0}))}willUpdate(e){e.has("state")&&this._open&&this._open!=="settings"&&!this.state.selection.roomIds.includes(this._open)&&(this._open=null)}connectedCallback(){super.connectedCallback(),window.addEventListener("keydown",this.#t,!0)}disconnectedCallback(){window.removeEventListener("keydown",this.#t,!0),super.disconnectedCallback()}updated(e){e.has("_open")&&this._open!==null&&this.renderRoot.querySelector(".settings-body, .row-expanded")?.scrollIntoView({block:"nearest"})}#t;#e(e){this._open=this._open===e?null:e}#n(e,a,s){return n=>{if(e){n.currentTarget.value=a;return}s(Ia(n))}}#s(...e){let a=e.filter(s=>!!s);return a.length?a.join(" "):l}#i(e,a,s){let n=this.#a,r=this._open==="settings",d=e.selection.cleaningMode,c=e.selection.coverageSetting,h=e.selection.roomSettings.some(v=>e.selection.roomIds.includes(v.roomId)&&(v.cleaningMode!==d||v.coverageSetting!==c))?n("v4_settings_mixed","Different per room"):L(n,{cleaningMode:d,coverageSetting:c}),p=d==="mop",u=a!==null;return i`
      <div class="ms-row settings-row">
        <button
          class="ms-disclosure"
          type="button"
          data-disclosure="settings"
          aria-expanded=${String(r)}
          aria-controls="clean-settings"
          @click=${()=>this.#e("settings")}
        ><span>${n("v4_clean_settings","Cleaning settings")}</span><span class="ms-disclosure__value">${h}</span>${y(j)}</button>
        ${r?i`
          <div id="clean-settings" class="settings-body">
            <div class="split">
              <label class="ms-field">${n("v4_cleaning_system","Cleaning mode")}
                <select
                  class="ms-select"
                  aria-disabled=${u?"true":l}
                  aria-describedby=${this.#s(a)}
                  .value=${d}
                  @change=${this.#n(u,d,v=>this.#o({type:"set-clean-settings",cleaningMode:v}))}
                >${ae.map(v=>i`<option value=${v} ?selected=${v===d}>${se(n,v)}</option>`)}</select>
              </label>
              <label class="ms-field">${n("vacuum_coverage","Vacuum coverage")}
                <select
                  class="ms-select"
                  aria-disabled=${u||p?"true":l}
                  aria-describedby=${this.#s(p&&"clean-mop-hint",a)}
                  .value=${c}
                  @change=${this.#n(u||p,c,v=>this.#o({type:"set-clean-settings",coverageSetting:v}))}
                >${G.map(v=>i`<option value=${v} ?selected=${v===c}>${Q(n,v)}</option>`)}</select>
              </label>
            </div>
            ${p?i`<p class="hint" id="clean-mop-hint">${n("v4_mop_coverage_hint","Vacuum coverage applies only when vacuuming. Use the robot's Double-pass mopping setting for an extra mop pass.")}</p>`:l}
            ${s?i`
              <div class="switch-row">
                <span class="switch-copy">
                  <span id="due-label">${n("v4_include_due_schedule","Include scheduled work that's due")}</span>
                  <small id="due-hint">${n("v4_include_due_schedule_hint","Turn off to use only your settings. Skipped work stays due for the next clean.")}</small>
                </span>
                <button
                  class="ms-switch"
                  type="button"
                  role="switch"
                  aria-checked=${String(e.selection.useRoomSchedule)}
                  aria-labelledby="due-label"
                  aria-describedby=${this.#s("due-hint",a)}
                  aria-disabled=${u?"true":l}
                  @click=${()=>{u||this.#o({type:"set-use-room-schedule",value:!e.selection.useRoomSchedule})}}
                ></button>
              </div>
            `:l}
          </div>
        `:l}
      </div>
    `}#d(e,a,s,n){let r=this.#a,d=e.manualRoomPreview.status==="error",c=a?te(r,e.locale,a):[],m=n===null?null:n==="invalid_cadence_policy"&&e.selection.useRoomSchedule&&e.selection.roomSettings.some(h=>h.cleaningMode!=="vacuum")?r("v4_room_preview_schedule_override",`The room schedule can't use the cleaning mode you chose. Turn off "Include scheduled work that's due", or choose another mode.`):r("v4_room_preview_blocked","These rooms can't be cleaned with the current settings. Change the settings or the rooms, then try again.");return!c.length&&!s&&!d&&!m?l:i`
      <div class="check-lines">
        ${c.map(h=>i`<p class="line" data-tone="due">${y(ee)}<span>${h}</span></p>`)}
        ${s?i`<p class="line" data-tone="info">${y(ee)}<span>${r("v4_room_parts","The robot cleans these rooms in {count} parts and may stop at the dock between parts.",{count:T(e.locale,s+1)})}</span></p>`:l}
        ${d?i`
          <p class="line" data-tone="warning">${y(P)}<span>${r("v4_room_preview_unavailable","Home Assistant couldn't check the room settings.")}</span>
            <button class="ms-btn ms-btn--sm ms-btn--secondary" type="button" @click=${()=>this.#o({type:"retry-room-preview"})}>${r("v4_retry","Try again")}</button>
          </p>
        `:l}
        ${m?i`<p class="line" data-tone="warning">${y(P)}<span>${m}</span></p>`:l}
      </div>
    `}#r(e,a,s,n,r,d){let c=this.#a,m=e.selection.roomIds.includes(a.roomId),h=e.selection.roomSettings.find(w=>w.roomId===a.roomId)??{roomId:a.roomId,cleaningMode:e.selection.cleaningMode,coverageSetting:e.selection.coverageSetting},p=r&&!m,u=n!==null,v=e.manualRoomPreview.status==="loading",g=d?.cadenceReasons??a.sharedCadenceReasons??a.sharedCadenceProgress?.reasons??[],f=m?St(c,g):null,_=this._open===a.roomId,b=`room-settings-${s}`,S=`room-mop-hint-${s}`,C=h.cleaningMode==="mop";return i`
      <div class="ms-row room-row">
        <label class="ms-check">
          <input
            type="checkbox"
            .checked=${m}
            aria-disabled=${u||p?"true":l}
            aria-describedby=${this.#s(n??(p&&"rooms-limit"))}
            @click=${w=>{(u||p)&&w.preventDefault()}}
            @change=${()=>this.#o({type:"toggle-room",roomId:a.roomId})}
          >
          <span class="row-lines">
            <bdi>${a.name}</bdi>
            ${m?i`<small>${v?c("v4_room_preview_loading","Checking settings\u2026"):L(c,d??h)}</small>`:l}
            ${f?i`<small class="problem-line">${y(P)}<span>${f}</span></small>`:l}
          </span>
        </label>
        ${m?i`
          <button
            class="ms-btn ms-btn--icon room-settings"
            type="button"
            data-room-disclosure=${a.roomId}
            aria-label=${c("v4_room_settings_named","Settings for {room}",{room:a.name})}
            aria-expanded=${String(_)}
            aria-controls=${b}
            @click=${()=>this.#e(a.roomId)}
          >${y(_?dt:mt)}</button>
        `:l}
        ${_?i`
          <div class="row-expanded" id=${b}>
            <div class="split">
              <label class="ms-field">${c("v4_cleaning_system","Cleaning mode")}
                <select
                  class="ms-select"
                  aria-label=${c("v4_room_cleaning_system_named","Cleaning mode for {room}",{room:a.name})}
                  aria-disabled=${u?"true":l}
                  aria-describedby=${this.#s(n)}
                  .value=${h.cleaningMode}
                  @change=${this.#n(u,h.cleaningMode,w=>this.#o({type:"patch-room-settings",roomId:a.roomId,cleaningMode:w}))}
                >${ae.map(w=>i`<option value=${w} ?selected=${w===h.cleaningMode}>${se(c,w)}</option>`)}</select>
              </label>
              <label class="ms-field">${c("vacuum_coverage","Vacuum coverage")}
                <select
                  class="ms-select"
                  aria-label=${c("v4_room_vacuum_coverage_named","Vacuum coverage for {room}",{room:a.name})}
                  aria-disabled=${u||C?"true":l}
                  aria-describedby=${this.#s(C&&S,n)}
                  .value=${h.coverageSetting}
                  @change=${this.#n(u||C,h.coverageSetting,w=>this.#o({type:"patch-room-settings",roomId:a.roomId,coverageSetting:w}))}
                >${G.map(w=>i`<option value=${w} ?selected=${w===h.coverageSetting}>${Q(c,w)}</option>`)}</select>
              </label>
            </div>
            ${C?i`<p class="hint" id=${S}>${c("v4_mop_coverage_hint","Vacuum coverage applies only when vacuuming. Use the robot's Double-pass mopping setting for an extra mop pass.")}</p>`:l}
          </div>
        `:l}
      </div>
    `}render(){let e=this.#a,a=this.state,s=a.resources.plans.value?.rooms??[],n=s.length===0,r=Z(a),d=!De(a),c=d?r?"rooms-description":"rooms-held":null,m=a.selection.roomIds.length,h=m>=100,p=He(a)?.preview??null,u=p?p.rooms.map(_=>({..._,name:Ae(a,_.roomId)??_.name})):null,v=_=>u?.find(b=>b.roomId===_)??null,g=(u??[]).some(_=>_.cadenceReasons.some(b=>Ft.includes(b)))||s.some(_=>a.selection.roomIds.includes(_.roomId)&&(_.sharedCadenceProgress?.mopDue||_.sharedCadenceProgress?.coverageDue||(_.sharedCadenceReasons??_.sharedCadenceProgress?.reasons??[]).some(b=>Ft.includes(b)))),f=r?e("v4_rooms_busy","Can't change rooms until the robot finishes or stops."):n?e("v4_no_rooms_plans","This floor has no rooms yet. Name rooms in the Matic app to see them here."):e("v4_choose_rooms_detail","Choose rooms on the map or in the list.");return i`
      <div class="stack">
        <p class="description" id="rooms-description">${f}</p>
        ${d&&!r?i`<span class="sr-only" id="rooms-held">${e("v4_reason_clean_rooms_verification","Waiting for the map to be ready.")}</span>`:l}
        ${n?l:i`
          <div class="list-header">
            <h3 class="ms-section-heading" id="rooms-heading">${e("v4_rooms_to_clean","Rooms to clean")}</h3>
            ${m?i`
              <small>${e("v4_rooms_selected","{count} selected",{count:T(a.locale,m)})}</small>
              <button
                class="ms-btn ms-btn--sm ms-btn--secondary clear"
                type="button"
                aria-disabled=${d?"true":l}
                aria-describedby=${this.#s(c)}
                @click=${()=>{d||this.#o({type:"clear-selection"})}}
              >${e("v4_clear","Clear")}</button>
            `:l}
          </div>
          ${h?i`<p class="limit" id="rooms-limit">${e("v4_room_limit_reached","Up to {limit} rooms fit in one clean, so remove one to add another.",{limit:100})}</p>`:l}
          ${this.#i(a,c,g)}
          ${this.#d(a,u,p?.missionBoundaries.length??0,p?.blocker??null)}
          <div class="room-list" role="group" aria-labelledby="rooms-heading">
            ${s.map((_,b)=>this.#r(a,_,b,c,h,v(_.roomId)))}
          </div>
        `}
      </div>
    `}};customElements.get(ge)||customElements.define(ge,Ue);var me=Math.round(.2*100),pe=Math.round(2.5*100),de=5,We=t=>Math.min(pe,Math.max(me,Math.round(t*100))),za=(t,o)=>o>0?Math.min(pe,Math.floor(t/de)*de+de):Math.max(me,Math.ceil(t/de)*de-de),Ge=class extends H{constructor(){super(...arguments);this.state=W()}static{this.properties={state:{attribute:!1},localize:{attribute:!1}}}static{this.styles=[D,q,O,F,Ee,M` :host{display:block;color:var(--ms-text);}.controls{display:grid;gap:var(--ms-space-2);padding:var(--ms-space-3);border:1px solid var(--ms-line);border-radius:var(--ms-radius-md);}.row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--ms-space-2);}.row>label{font-size:var(--ms-t-sm);font-weight:var(--ms-w-medium);}.hint{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.sr-only{position:absolute;overflow:hidden;inline-size:1px;block-size:1px;margin:-1px;clip-path:inset(50%);white-space:nowrap;}`]}#a(e,a,s){return I(this.localize,e,a,s)}#o(e){this.dispatchEvent(new CustomEvent(V,{detail:e,bubbles:!0,composed:!0}))}#t(e){this.#o({type:"set-brush",value:e/100})}#e(e){let a=e.currentTarget,s=We(this.state.draw.brushMeters),n=Number(a.value.trim()),r=a.validity.badInput||a.value.trim()===""||!Number.isFinite(n)?s:We(n/100);a.value=String(r),r!==s&&this.#t(r)}#n(e){let a=e.currentTarget.valueAsNumber;Number.isFinite(a)&&this.#t(We(a/100))}render(){let e=We(this.state.draw.brushMeters),a=r=>new Intl.NumberFormat(this.state.locale,{style:"unit",unit:"centimeter",unitDisplay:"short"}).format(r),s=this.#a("brush_size","Brush width"),n=r=>{let d=r<0?e<=me?this.#a("v4_brush_min_reason","Can't make the brush narrower than {size}.",{size:a(me)}):null:e>=pe?this.#a("v4_brush_max_reason","Can't make the brush wider than {size}.",{size:a(pe)}):null,c=r<0?"brush-min":"brush-max";return i`<button
        class="ms-btn ms-btn--icon"
        type="button"
        aria-label=${r<0?this.#a("v4_stepper_decrease","Decrease {label}",{label:s}):this.#a("v4_stepper_increase","Increase {label}",{label:s})}
        aria-controls="brush"
        aria-disabled=${d?"true":l}
        aria-describedby=${d?c:l}
        title=${d??l}
        @click=${()=>{d||this.#t(za(e,r))}}
      >${y(r<0?xe:K)}${d?i`<span class="sr-only" id=${c}>${d}</span>`:l}</button>`};return i`
      <div class="controls" role="group" aria-label=${this.#a("v4_drawing_precision","Drawing precision")}>
        <div class="row">
          <label for="brush">${s}</label>
          <span class="ms-stepper">
            ${n(-1)}
            <input
              id="brush"
              type="number"
              inputmode="numeric"
              min=${me}
              max=${pe}
              step="1"
              .value=${String(e)}
              @change=${this.#e}
              aria-label=${this.#a("v4_brush_width_cm","Brush width in centimeters")}
            />
            ${n(1)}
          </span>
        </div>
        <input
          class="ms-range"
          type="range"
          min=${me}
          max=${pe}
          step="1"
          .value=${String(e)}
          @input=${this.#n}
          aria-label=${this.#a("v4_brush_width_slider","Brush width slider")}
          aria-valuetext=${a(e)}
        />
        <p class="hint">${this.#a("v4_precision_hint","Strokes follow the map's resolution. Zooming changes the view, not the area.")}</p>
      </div>
    `}};customElements.get(he)||customElements.define(he,Ge);var La=(t,o,e)=>{let a=(h,p,u)=>I(e,h,p,u),s=ne(o),n=o.cadenceResetRequest,r=o.resources.plans.value,d=n&&r?.rooms.find(h=>h.roomId===n.roomId)?.name||n?.roomId||"room",c=n?r?.plans.find(h=>h.id===n.planId)?.rooms.find(h=>h.roomId===n.roomId)?.cadence?.scope==="shared":!1,m=n?.mode??"mop";switch(t){case"confirmDeletePlan":return s&&{title:a("v4_delete_plan","Delete plan?"),detail:a("v4_delete_plan_detail",`Automations that run "{name}" will stop working, and the robot won't move.`,{name:s.name}),...s.successor===void 0?{}:{consequence:s.successor===null?a("v4_delete_plan_none","You'll have no default plan."):a("v4_delete_plan_default","{new_default} becomes your default plan.",{new_default:s.successor})},cancelLabel:a("v4_cancel","Cancel"),confirmLabel:a("plan_delete","Delete"),action:"delete-plan"};case"confirmDeleteArea":return s&&{title:a("v4_delete_area","Delete area?"),detail:a("v4_delete_area_detail",`Automations that clean "{name}" will stop working, and the robot won't move.`,{name:s.name}),...s.successor===void 0?{}:{consequence:s.successor===null?a("v4_delete_area_none","No custom area will be selected."):a("v4_delete_area_selected","{area} becomes the selected custom area.",{area:s.successor})},cancelLabel:a("v4_cancel","Cancel"),confirmLabel:a("area_delete","Delete"),action:"delete-area"};case"confirmResetCadence":return{title:m==="mop"?a("v4_reset_mop_cadence_title","Reset mopping progress?"):a("v4_reset_coverage_cadence_title","Reset vacuum rotation progress?"),detail:c?a("v4_reset_shared_cadence_detail","The count for {room} starts again in every plan that shares its schedule, and work brought forward to the next clean goes back to its schedule. Other work and cleaning history don't change.",{room:d}):a("v4_reset_private_cadence_detail","The count for {room} starts again in this plan only, and work brought forward to the next clean goes back to its schedule. Other work and cleaning history don't change.",{room:d}),cancelLabel:a("v4_cancel","Cancel"),confirmLabel:a("v4_reset","Reset"),action:"reset-room-cadence"}}},Na=(t,o,e)=>{let a=t;if(!Je(a.detail))return;if(et(o,a.detail)){t.stopPropagation(),e(a.detail);return}if(a.detail?.type!=="open-dialog")return;let s=a.composedPath().find(n=>n instanceof HTMLElement&&n.hasAttribute("data-dialog-launcher"));return s instanceof HTMLElement?s:void 0},Aa=(t,o,e,a)=>{let s=t.cadenceResetRequest;e({type:"dismiss-top-layer"}),o!=="reset-room-cadence"?a(o):s&&a({id:o,planId:s.planId,roomId:s.roomId,mode:s.mode})},Wa=(t,o)=>{let e=t.cadenceResetRequest;return t.dialog!=="confirmResetCadence"||!e?null:o.querySelector(J)?.shadowRoot?.querySelector(B)?.shadowRoot?.querySelector(`[data-room-disclosure="${CSS.escape(e.roomId)}"]`)??null};var Qe=class{constructor(o){this.menu=new X(o,".overflow-wrap",".overflow")}render({state:o,narrow:e,t:a,intent:s,diagnostics:n}){let r=(c,m,h)=>i`
      <button class="ms-row ms-row--menu" type="button" role="menuitemradio" aria-checked=${String(c)} data-selected=${c?"true":l} tabindex="-1" @click=${h}><span>${m}</span>${c?y(pt):l}</button>
    `,d=(c,m)=>r(o.quality===c,m,()=>s({type:"set-quality",quality:c}));return i`
      <div id="map-options" class="overflow-menu ms-surface ms-surface--overlay" role="menu" aria-label=${a("v4_map_options","Map options")}>
        ${e?i`
          <div role="group" aria-labelledby="menu-display">
            <p class="menu-heading" id="menu-display" role="presentation">${a("v4_map_display","Map display")}</p>
            ${Se(o)==="top"?i`
              ${r(o.appearance==="photo",a("map_style_photo","Photo"),()=>s({type:"set-appearance",appearance:"photo"}))}
              ${r(o.appearance==="rooms",a("v4_room_colours","Room colors"),()=>s({type:"set-appearance",appearance:"rooms"}))}
            `:l}
            <button
              class="ms-row ms-row--menu"
              type="button"
              role="menuitemcheckbox"
              aria-checked=${String(o.labelsVisible)}
              tabindex="-1"
              @click=${()=>s({type:"toggle-labels"})}
            ><span>${a("v4_room_names","Room names")}</span><span class="ms-switch" aria-checked=${String(o.labelsVisible)} aria-hidden="true"></span></button>
          </div>
        `:l}
        <div role="group" aria-labelledby="menu-detail">
          <p class="menu-heading" id="menu-detail" role="presentation">${a("map_quality_label","Map detail")}</p>
          ${d("auto",a("map_quality_auto","Auto detail"))}
          ${d("efficient",a("map_quality_efficient","Efficient"))}
          ${d("balanced",a("map_quality_balanced","Balanced"))}
          ${d("maximum",a("map_quality_maximum","Maximum"))}
        </div>
        <button class="ms-row ms-row--menu" type="button" role="menuitem" tabindex="-1" @click=${()=>{this.menu.close(!1),n()}}>${a("v4_map_diagnostics","Map diagnostics")}</button>
      </div>
    `}};var Ha=t=>i`
  <p id="zone-keyboard-help" class="sr-only">${t("v4_zone_keyboard_help","Focus the map, aim with arrow keys, and press Enter to place points. The edges join automatically after three points. Keep adding points or Tab to a point; arrows move it, Delete removes it, and Escape cancels a drag.")}</p>
  <p id="keyboard-draw-help" class="sr-only">${t("v4_keyboard_draw_help","Focus the map, use arrow keys to aim, then Enter to paint or erase at the crosshair. D selects Paint; E selects Erase.")}</p>
`,Da=({state:t,coarse:o,t:e,close:a})=>{let s=t.workflow==="draw",n=Se(t)==="top",r=e("v4_how_to_move","How to move the map"),d=o?[[e("v4_touch","Touch"),s?e("v4_touch_draw_help","Drag to paint \xB7 two fingers to move or zoom"):e("v4_touch_help","Drag to move the map \xB7 pinch to zoom \xB7 twist two fingers to rotate")]]:[[e("v4_trackpad","Trackpad"),e("v4_trackpad_help","Scroll to move the map \xB7 pinch to zoom \xB7 twist to rotate")],[e("v4_mouse","Mouse"),s?e("v4_mouse_draw_help","Drag to paint \xB7 right-drag or Space-drag to move \xB7 wheel to zoom"):n?e("v4_mouse_top_help","Drag to move the map \xB7 wheel to zoom"):e("v4_mouse_help","Drag to move the map \xB7 right-drag or Shift-drag to rotate \xB7 wheel to zoom")],[e("v4_keyboard","Keyboard"),s?t.draw.tool==="outline"?e("v4_zone_keyboard_help","Focus the map, aim with arrow keys, and press Enter to place points. The edges join automatically after three points. Keep adding points or Tab to a point; arrows move it, Delete removes it, and Escape cancels a drag."):e("v4_keyboard_draw_help","Focus the map, use arrow keys to aim, then Enter to paint or erase at the crosshair. D selects Paint; E selects Erase."):n?e("v4_keyboard_top_help","WASD or arrows to move \xB7 +/\u2212 to zoom \xB7 0 to fit"):e("v4_keyboard_help","WASD to move \xB7 Q/E or arrows to orbit \xB7 +/\u2212 to zoom \xB7 0 to fit")]];return i`
    <div id="navigation-help" class="navigation-help ms-surface ms-surface--floating" role="dialog" aria-modal="false" aria-label=${r}>
      <header>
        <h2>${r}</h2>
        <button class="ms-btn ms-btn--sm" type="button" @click=${a}>${e("v4_close","Close")}</button>
      </header>
      <dl>${d.map(([c,m])=>i`<dt>${c}</dt><dd>${m}</dd>`)}</dl>
    </div>
  `};var qa=(t,o)=>{let{tool:e}=o.draw;if(e==="pan")return null;let a=window.matchMedia("(any-pointer: coarse)").matches;return e==="outline"?a?t("v4_points_hint_touch","Tap to add points \xB7 two fingers to move the map"):t("v4_points_hint_pointer","Click to add points \xB7 right-drag to move the map"):a?t("v4_draw_hint_touch","Drag to paint \xB7 two fingers to move the map"):t("v4_draw_hint_pointer","Drag to paint \xB7 right-drag or Space-drag to move the map")},Ut=re(B),Gt=re(ge),Qt=re(he),fe=t=>t.currentTarget.value,Xe=class extends H{constructor(){super(...arguments);this.state=W();this.narrow=!1;this._historyPreviewPosition=null;this.#a=new gt(this,()=>import("./diagnostics-panel-MWXWNFCO.js"));this.#o="";this.#i=(e,a,s)=>this.#t(e,a,s)}static{this.properties={state:{attribute:!1},localize:{attribute:!1},dates:{attribute:!1},_historyPreviewPosition:{state:!0},narrow:{type:Boolean}}}static{this.styles=[D,q,O,F,M` :host{display:block;min-inline-size:0;container-type:inline-size;}.ms-row--danger{color:var(--ms-danger);}.sr-only{position:absolute;overflow:hidden;inline-size:1px;block-size:1px;margin:-1px;clip-path:inset(50%);white-space:nowrap;}button,select,input[type="checkbox"]{cursor:pointer;}.stack{display:grid;gap:var(--ms-space-3);}.subtle{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.loading,.empty,.problem,.notice{--ms-local:var(--ms-surface-sunken);padding:var(--ms-space-3);border-radius:var(--ms-radius-md);background:var(--ms-local);font-size:var(--ms-t-sm);line-height:var(--ms-lh-snug);}.problem,.notice[data-tone="warning"]{--ms-local:color-mix(in srgb,var(--notice-tone) 12%,var(--ms-surface-card));border-inline-start:3px solid var(--notice-tone);color:var(--ms-text);}.problem{--notice-tone:var(--ms-danger);}.notice[data-tone="warning"]{--notice-tone:var(--ms-warning);}.split{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--ms-space-2);}.list{display:grid;gap:var(--ms-space-2);}.group{display:grid;gap:var(--ms-space-2);}.floor[aria-current="true"]{border-color:var(--ms-resolved-indicator,var(--ms-accent));background:color-mix(in srgb,var(--ms-accent) 12%,var(--ms-local));}.problem p{margin:0;}@media (forced-colors:active){.floor[aria-current="true"]{forced-color-adjust:none;color:HighlightText;background:Highlight;border-color:Highlight;}}.toolbar{display:flex;flex-wrap:wrap;gap:var(--ms-space-2);}.checkbox{display:flex;align-items:center;gap:var(--ms-space-2);min-block-size:var(--ms-control);font-size:var(--ms-t-xs);font-weight:var(--ms-w-medium);}.checkbox input{inline-size:1.2rem;block-size:1.2rem;}.floor small,.snapshot small,.list-button small{margin-inline-start:auto;color:color-mix(in srgb,var(--ms-text) 78%,var(--ms-local));font-weight:var(--ms-w-regular);}.timeline{display:grid;gap:var(--ms-space-2);}.timeline-ends{display:flex;justify-content:space-between;margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}@media (max-width:25rem){.split{grid-template-columns:1fr;}}.area-row .ms-row__body{display:grid;gap:0.125rem;}.area-row bdi{overflow:hidden;min-inline-size:0;text-overflow:ellipsis;white-space:nowrap;}.area-row small{color:var(--ms-text-quiet);}.area-row .ms-row__trail:dir(rtl) .ms-icon{scale:-1 1;}.lines{display:grid;gap:0.125rem;color:var(--ms-text);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}.line{display:flex;gap:var(--ms-space-1);align-items:flex-start;}.line .ms-icon{flex:none;inline-size:1rem;block-size:1rem;color:var(--ms-warning);}.empty-card{display:grid;gap:var(--ms-space-2);padding:var(--ms-space-4);border:1px solid var(--ms-line);border-radius:var(--ms-radius-md);}.empty-card h3{margin:0;font-size:var(--ms-t-md);}.empty-card p{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-md);line-height:var(--ms-lh-normal);}.empty-card .ms-btn{justify-self:start;}.switch-row{display:flex;gap:var(--ms-space-3);align-items:center;min-block-size:var(--ms-control);}.switch-copy{display:grid;flex:1;gap:0.125rem;min-inline-size:0;font-size:var(--ms-t-md);}.switch-copy small,.reason{margin:0;color:var(--ms-text-quiet);font-size:var(--ms-t-xs);line-height:var(--ms-lh-snug);}`]}#a;#o;willUpdate(e){if(!e.has("state"))return;let{workflow:a,selection:s}=this.state,n=`${a}:${s.floorId}:${s.historyId??"live"}`;n!==this.#o&&(this.#o=n,this._historyPreviewPosition=null)}disconnectedCallback(){super.disconnectedCallback()}#t(e,a,s){return I(this.localize,e,a,s)}#e(){let e=st(this.state);return e?this.#t(e.reasonKey,e.reason):null}#n(e){return se(this.#i,e)}#s(e){return Q(this.#i,e)}#i;#d(e){return e==="vacuum"?l:i`<p class="subtle">${this.#t("v4_mop_coverage_hint","Vacuum coverage applies only when vacuuming. Use the robot's Double-pass mopping setting for an extra mop pass.")}</p>`}#r(e){this.dispatchEvent(new CustomEvent(V,{detail:e,bubbles:!0,composed:!0}))}#m(e){switch(e){case"rooms":case"plans":case"plan":return{loading:this.#t("v4_loading_rooms_plans","Loading rooms and plans\u2026"),unavailable:this.#t("v4_rooms_plans_unavailable","Home Assistant couldn't load rooms and plans."),empty:this.#t("v4_no_rooms_plans","This floor has no rooms yet. Name rooms in the Matic app to see them here.")};case"areas":case"draw":case"areaReview":return{loading:this.#t("v4_loading_areas","Loading saved areas\u2026"),unavailable:this.#t("v4_areas_unavailable","Home Assistant couldn't load your saved areas."),empty:""};case"history":return{loading:this.#t("v4_loading_history","Loading map history\u2026"),unavailable:this.#t("v4_history_unavailable","Map history is unavailable right now."),empty:this.#t("v4_no_map_history","No saved map snapshots yet.")}}}#p({status:e,value:a},s,n){let r=this.#m(n);return a===null&&(e==="idle"||e==="loading")?i`<div class="loading" role="status">${r.loading}</div>`:e==="error"?i`
        <div class="stack">
          <div class="problem" role="alert">${r.unavailable}</div>
          <div class="toolbar">
            <button class="ms-btn ms-btn--secondary" type="button" @click=${()=>this.#r({type:"open-workflow",workflow:n})}>${this.#t("v4_retry","Try again")}</button>
          </div>
        </div>
      `:e==="empty"?i`<div class="empty">${r.empty}</div>`:s}#u(){return this.#p(this.state.resources.plans,ie`<${Gt}
      .state=${this.state}
      .localize=${this.localize}
    ></${Gt}>`,"rooms")}#g(){let e=this.state.workflow==="plans"?"plans":"plan";return this.#p(this.state.resources.plans,ie`<${Ut}
      .state=${this.state}
      .localize=${this.localize}
    ></${Ut}>`,e)}#c(){let e=this.narrow?null:qa(this.#i,this.state);return i`
      <div class="stack">
        ${e?i`<p class="subtle draw-hint">${e}</p>`:l}
        ${this.state.precisionOpen&&!this.narrow?ie`<${Qt} .state=${this.state} .localize=${this.localize}></${Qt}>`:l}
      </div>
    `}#l(){let{status:e,value:a}=this.state.resources.areas,s=this.#m("areas");if(a===null&&(e==="idle"||e==="loading"))return i`<div class="loading" role="status">${s.loading}</div>`;let n=this.#e(),r=n?"areas-held-reason":l,d=n?"true":l,c=u=>()=>{n||this.#r(u)},m=this.#t("area_new","New area"),h=e==="error"?i`
      <div class="problem" role="alert">${s.unavailable}</div>
      <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" @click=${()=>this.#r({type:"open-workflow",workflow:"areas"})}>${this.#t("v4_retry","Try again")}</button></div>
    `:l,p=a?.areas??[];return p.length?i`<div class="stack">
      ${h}
      <p class="subtle">${this.#t("v4_choose_area_detail","Tap an area to clean it or change it.")}</p>
      <div class="list" role="list">
        ${p.map(u=>{let v=u.canRebind||u.status==="review",g=!v&&u.status!=="current";return i`<div role="listitem"><button
            class="ms-row ms-row--card area-row"
            type="button"
            data-area-row=${u.id}
            aria-disabled=${d}
            aria-describedby=${r}
            @click=${c({type:"select-area",areaId:u.id,workflow:"areaReview"})}
          >
            <span class="ms-row__body">
              <strong><bdi>${u.name}</bdi></strong>
              <small>${L(this.#i,u)}</small>
              ${v||g?i`<span class="lines"><span class="line" data-tone="warning">${y(P)}<span>${v?this.#t("v4_area_row_check","Map changed \xB7 Check it before cleaning"):this.#t("v4_area_row_redraw","Redraw it before cleaning")}</span></span></span>`:l}
            </span>
            <span class="ms-row__trail">${y(j)}</span>
          </button></div>`})}
        <div role="listitem"><button class="ms-row ms-row--card" type="button" data-area-new aria-disabled=${d} aria-describedby=${r} @click=${c({type:"open-workflow",workflow:"draw"})}>
          <span class="ms-row__lead">${y(K)}</span>
          <span class="ms-row__body"><strong>${m}</strong></span>
        </button></div>
      </div>
      ${n?i`<p class="sr-only" id="areas-held-reason">${n}</p>`:l}
    </div>`:i`<div class="stack">
        ${h}
        ${a===null&&e==="error"?l:i`<div class="empty-card">
          <h3>${this.#t("v4_no_areas","No custom areas yet")}</h3>
          <p>${this.#t("v4_no_areas_hint","Draw an area on the map to clean just that spot.")}</p>
          <button class="ms-btn ms-btn--primary" type="button" data-area-new aria-disabled=${d} aria-describedby=${r} @click=${c({type:"open-workflow",workflow:"draw"})}>${m}</button>
        </div>`}
        ${n?i`<p class="sr-only" id="areas-held-reason">${n}</p>`:l}
      </div>`}#h(){let e=this.state.areaDraft,a=this.state.resources.areas,s=e.canRebind||e.status==="review",n=!s&&(e.status==="stale"||e.status==="unknown"),r=this.#e(),d=r?"review-held-reason":l,c=r?"true":l,m=Z(this.state),h=ne(this.state,"confirmDeleteArea")!==void 0;return i`
      <div class="stack">
        ${s?i`<div class="notice" data-tone="warning" role="status">${this.#t("area_review_required","The map changed since you saved this area, so save it again or redraw it.")}</div>`:l}
        ${n?i`<div class="problem" role="alert">${this.#t("area_redraw_required","Home Assistant can't use this area as it was saved, so redraw it.")}</div>`:l}
        ${a.status==="error"?i`
          <div class="stack">
            <div class="problem" role="alert">${this.#m("areaReview").unavailable}</div>
            <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" @click=${()=>this.#r({type:"open-workflow",workflow:"areaReview"})}>${this.#t("v4_retry","Try again")}</button></div>
          </div>
        `:l}
        <label class="field ms-field">${this.#t("area_name","Area name")}
          <input maxlength="128" autocomplete="off" .value=${e.name} ?readonly=${!!r} aria-disabled=${c} aria-describedby=${d} @input=${p=>{r||this.#r({type:"patch-area-draft",patch:{name:fe(p)}})}}>
        </label>
        <div class="split">
          <label class="field ms-field">${this.#t("v4_cleaning_system","Cleaning mode")}
            <select .value=${e.cleaningMode} aria-disabled=${c} aria-describedby=${d} @change=${p=>{if(r){p.currentTarget.value=e.cleaningMode;return}this.#r({type:"patch-area-draft",patch:{cleaningMode:fe(p)}})}}>${ae.map(p=>i`<option value=${p} ?selected=${p===e.cleaningMode}>${this.#n(p)}</option>`)}</select>
          </label>
          <label class="field ms-field">${this.#t("vacuum_coverage","Vacuum coverage")}
            <select ?disabled=${e.cleaningMode==="mop"} .value=${e.coverageSetting} aria-disabled=${c} aria-describedby=${d} @change=${p=>{if(r){p.currentTarget.value=e.coverageSetting;return}this.#r({type:"patch-area-draft",patch:{coverageSetting:fe(p)}})}}>${G.map(p=>i`<option value=${p} ?selected=${p===e.coverageSetting}>${this.#s(p)}</option>`)}</select>
          </label>
        </div>
        ${this.#d(e.cleaningMode)}
        ${m?i`
          <div class="toolbar">
            <button class="ms-btn ms-btn--secondary" type="button" data-redraw aria-disabled=${c} aria-describedby=${d} @click=${()=>{r||this.#r({type:"open-workflow",workflow:"draw"})}}>${this.#t("v4_edit_outline","Redraw")}</button>
          </div>
        `:l}
        ${r?i`<p class="sr-only" id="review-held-reason">${r}</p>`:l}
        ${e.id===null?l:ze(this.#i,this.state,{kind:"area",id:e.id},p=>this.#r(p))}
        ${h?i`
          <button
            class="list-button ms-row ms-row--danger"
            type="button"
            data-dialog-launcher="confirmDeleteArea"
            aria-disabled=${c}
            aria-describedby=${d}
            @click=${()=>{r||this.#r({type:"open-dialog",dialog:"confirmDeleteArea"})}}
          >${this.#t("area_delete","Delete")}</button>
        `:l}
      </div>
    `}#_(){let e=this.state.resources.history,a=e.value,s=a?.floors.find(_=>_.id===this.state.selection.floorId)||a?.floors.find(_=>_.active)||a?.floors[0],n=s?.snapshots||[],r=this.state.selection.historyId?Math.max(0,n.findIndex(_=>_.id===this.state.selection.historyId)):n.length,d=this.#t("map_timeline_live_action","Live"),c=!!s?.active,m=c?n.length:n.length-1,h=Math.min(this._historyPreviewPosition??r,m),p=n[h],u=this.#e(),v=u?"true":l,g=u?"history-held-reason":l,f=this.state.dataMode==="live"&&this.state.floor.readOnly;return this.#p(e,i`
      <div class="stack">
        ${f?i`<p class="subtle">${this.#t("v4_reason_live_map_required","Can't edit until you show the live map.")}</p>`:l}
        ${(a?.floors.length||0)>1?i`
          <div class="group">
            <h3 class="ms-section-heading" id="floors-heading">${this.#t("v4_mapped_floors","Mapped floors")}</h3>
            <div class="list" role="group" aria-labelledby="floors-heading">
            ${(a?.floors||[]).map((_,b)=>i`
              <button
                class="floor ms-row"
                type="button"
                aria-current=${String(_.id===s?.id)}
                aria-disabled=${v}
                aria-describedby=${g}
                @click=${()=>{u||this.#r({type:"set-floor",floorId:_.id})}}
              >
                <span>${_.label||(_.active?this.#t("v4_current_floor","Current floor"):this.#t("v4_saved_floor","Saved floor {number}",{number:_.ordinal??b}))}</span>
                <small>${_.active?d:this.#t("v4_saved_map","Saved map")}</small>
              </button>
            `)}
            </div>
          </div>
        `:l}
        <div class="timeline">
          ${n.length>=3?i`
            <label class="field ms-field">${this.#t("map_timeline_label","Map timeline")}
              <input
                type="range"
                class="ms-range"
                min="0"
                max=${String(m)}
                step="1"
                .value=${String(h)}
                aria-valuetext=${p?Oe(p.createdAt,this.dates):d}
                aria-disabled=${v}
                aria-describedby=${g}
                @input=${_=>{if(u){_.currentTarget.value=String(r);return}this._historyPreviewPosition=Number(fe(_))}}
                @change=${_=>{if(u){_.currentTarget.value=String(r);return}let b=Number(fe(_));this._historyPreviewPosition=null,this.#r({type:"set-history",historyId:b===n.length?null:n[b]?.id||null})}}
              >
            </label>
            <p class="timeline-ends" aria-hidden="true"><span>${this.#t("map_timeline_oldest","Oldest")}</span><span>${c?d:this.#t("map_timeline_newest","Newest")}</span></p>
          `:l}
          <div class="list">
            ${n.map((_,b)=>i`
              <button class="snapshot ms-row" type="button" aria-current=${String(_.id===this.state.selection.historyId)} aria-disabled=${v} aria-describedby=${g} @click=${()=>{u||this.#r({type:"set-history",historyId:_.id})}}>
                <span>${Oe(_.createdAt,this.dates)}</span><small>${this.#t("v4_history_position","{position} of {count}",{position:b+1,count:n.length})}</small>
              </button>
            `)}
          </div>
        </div>
        ${u?i`<p class="sr-only" id="history-held-reason">${u}</p>`:l}
      </div>
    `,"history")}#v(){return this.#a.request(),this.#a.status!=="ready"?_t(this.#a.status,this.localize,this.retry):i`<matic-map-diagnostics-v4
      .state=${this.state}
      .localize=${this.localize}
      .disabled=${this.state.command!=="idle"&&this.state.command!=="failed"}
    ></matic-map-diagnostics-v4>`}render(){switch(this.state.workflow){case"rooms":return this.#u();case"plans":case"plan":return this.#g();case"areas":return this.#l();case"draw":return this.#c();case"areaReview":return this.#h();case"history":return this.#_();case"support":return this.#v();case"none":return l}}};customElements.get(J)||customElements.define(J,Xe);export{Qe as MapOptions,Xe as MaticMapWorkflowV4,Fe as actionReason,Aa as confirmDialog,La as dialogCopy,Na as dialogLauncher,Wa as dialogReturnTarget,ga as drawCancel,Nt as drawExit,qa as drawHint,Ha as drawRecipes,ba as focusPlanTarget,F as formControls,xa as homeShortcuts,va as planCancel,ua as planTitle,ha as planTools,Da as renderMapHelp,Ma as roomTapAnnouncement,Ta as roomsGripLine,Pa as roomsSummary,Xt as shellWorkflowStyles};
/*! Bundled license information:

lit-html/directive.js:
lit-html/directives/repeat.js:
  (**
   * @license
   * Copyright 2017 Google LLC
   * SPDX-License-Identifier: BSD-3-Clause
   *)

lit-html/directive-helpers.js:
  (**
   * @license
   * Copyright 2020 Google LLC
   * SPDX-License-Identifier: BSD-3-Clause
   *)
*/
