'use strict';
// Shared by the planning window, Call Sheet, and the linked schedule model.
(function (root, makeCalendar) {
  if (typeof module === 'object' && module.exports) module.exports = makeCalendar();
  else root.StationCalendar = makeCalendar();
})(globalThis, () => {
  const DAY = 86400000;
  const weekdays = Object.freeze(['Sun','Mon','Tue','Wed','Thu','Fri','Sat']);
  const stamp = date => Date.parse(date + 'T12:00:00Z');
  const iso = time => new Date(time).toISOString().slice(0,10);
  const weekday = date => new Date(stamp(date)).getUTCDay();
  const offsetDate = (date, days) => iso(stamp(date)+days*DAY);
  const escape = text => String(text??'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const monthFormat = new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
  const dayFormat = new Intl.DateTimeFormat(undefined,{dateStyle:'full',timeZone:'UTC'});
  const monthLabel = month => monthFormat.format(stamp(month+'-01'));
  const dateLabel = date => dayFormat.format(stamp(date));

  function validDate(date) {
    return typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      date>='1900-01-01' && date<='2100-12-31' && Number.isFinite(stamp(date)) && iso(stamp(date))===date;
  }
  function weekRange(date) {
    const index = weekday(date);
    return {key:offsetDate(date,-index),end:offsetDate(date,6-index)};
  }
  function monthGrid(month) {
    const first=month+'-01';
    if (!validDate(first)) throw Error('Choose a valid calendar month.');
    const {key:start}=weekRange(first);
    return Array.from({length:42},(_,i)=>offsetDate(start,i));
  }
  function shiftMonth(month, step) {
    const date=new Date(stamp(month+'-01'));
    date.setUTCMonth(date.getUTCMonth()+step);
    const first=iso(date.getTime());
    return validDate(first)?first.slice(0,7):month;
  }
  const weekend = date => [0,6].includes(weekday(date));

  function formatDate(date,format='iso') {
    return format==='mdy'&&/^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date.slice(5,7)+'/'+date.slice(8,10)+'/'+date.slice(0,4) : date;
  }
  function parseDate(value,format='iso') {
    const text=typeof value==='string'?value.trim():'';
    if(format!=='mdy')return validDate(text)?text:null;
    const parts=text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const date=parts&&parts[3]+'-'+parts[1].padStart(2,'0')+'-'+parts[2].padStart(2,'0');
    return validDate(date)?date:null;
  }

  function dateField({id,label,value,format='iso',expanded=false,attributes=''}) {
    const safe=escape(id);
    const hint=format==='mdy'?'MM/DD/YYYY':'YYYY-MM-DD';
    return `<div class="station-date-field" data-date-field data-date-format="${format}">
      <label class="field" for="${safe}">${escape(label)}
        <input id="${safe}" data-date-input type="text" placeholder="${hint}" maxlength="10" autocomplete="off" spellcheck="false" value="${escape(formatDate(value,format))}" aria-describedby="${safe}-format" ${attributes}>
      </label>
      <small class="station-date-format" id="${safe}-format">${hint}</small>
      ${expanded?'':`<button type="button" class="station-picker-toggle" data-date-toggle aria-expanded="false" aria-controls="${safe}-calendar">Choose on calendar</button>`}
      <div id="${safe}-calendar" class="station-field-calendar" ${expanded?'':'hidden'}>
        <div class="station-picker-nav">
          <button type="button" data-picker-step="-1" aria-label="Previous calendar month">‹</button>
          <output data-picker-month aria-live="polite"></output>
          <button type="button" data-picker-step="1" aria-label="Next calendar month">›</button>
        </div>
        <div data-picker-grid class="station-picker-grid" role="group" aria-label="Choose a shooting date"></div>
      </div>
    </div>`;
  }

  const connected = new WeakSet();
  function connectPicker(field,{initialDate,unavailable=()=>''}={}) {
    if (connected.has(field)) return;
    connected.add(field);
    const input=field.querySelector('[data-date-input]');
    const toggle=field.querySelector('[data-date-toggle]');
    const calendar=field.querySelector('.station-field-calendar');
    const grid=calendar.querySelector('[data-picker-grid]');
    const heading=calendar.querySelector('[data-picker-month]');
    const [previous,next]=calendar.querySelectorAll('[data-picker-step]');
    const format=field.dataset.dateFormat;
    const inputDate=()=>parseDate(input.value,format);
    let cursor=[inputDate(),initialDate].find(validDate) || iso(Date.now());
    let month=cursor.slice(0,7);
    const dayButton=date=>grid.querySelector(`[data-picker-date="${date}"]`);

    function render() {
      const label=monthLabel(month);
      if (heading.textContent!==label) heading.textContent=label;
      previous.disabled=month==='1900-01';
      next.disabled=month==='2100-12';
      grid.innerHTML=weekdays.map(day=>`<b>${day}</b>`).join('')+monthGrid(month).map(date=>{
        const reason=validDate(date)?unavailable(date):'Outside supported dates';
        const label=(format==='mdy'?weekdays[weekday(date)]+' '+formatDate(date,format):dateLabel(date))+(reason?' · '+reason:'');
        const classes=[date.slice(0,7)===month?'':'outside-month',weekend(date)?'calendar-weekend':''].filter(Boolean);
        return `<button type="button" data-picker-date="${date}" tabindex="${date===cursor?0:-1}" aria-label="${escape(label)}" aria-pressed="${date===inputDate()}" aria-disabled="${!!reason}" class="${classes.join(' ')}">${Number(date.slice(8))}</button>`;
      }).join('');
    }
    function goDate(date,focus=false) {
      if (!validDate(date)) return;
      cursor=date;
      month=date.slice(0,7);
      if (!calendar.hidden) render();
      if (focus) dayButton(cursor)?.focus();
    }
    function stepMonth(date,step) {
      const target=shiftMonth(date.slice(0,7),step);
      const last=offsetDate(shiftMonth(target,1)+'-01',-1);
      // December 2100 has no following supported month.
      const max=target==='2100-12'?31:Number(last.slice(8));
      return target+'-'+String(Math.min(Number(date.slice(8)),max)).padStart(2,'0');
    }
    for (const button of [previous,next]) {
      button.addEventListener('click',()=>{
        goDate(stepMonth(cursor,Number(button.dataset.pickerStep)));
        if (button.disabled) (button===previous?next:previous).focus();
      });
    }
    toggle?.addEventListener('click',()=>{
      if (input.disabled) return;
      calendar.hidden=!calendar.hidden;
      toggle.setAttribute('aria-expanded',String(!calendar.hidden));
      if (!calendar.hidden) {
        if (inputDate()) goDate(inputDate(),true);
        else {render();dayButton(cursor)?.focus();}
      }
    });
    input.addEventListener('input',()=>{const date=inputDate();if (date) goDate(date);});
    grid.addEventListener('keydown',event=>{
      const button=event.target.closest('[data-picker-date]');
      if (!button || event.altKey||event.ctrlKey||event.metaKey) return;
      const date=button.dataset.pickerDate;
      const steps={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-weekday(date),End:6-weekday(date)};
      let target;
      if (Object.hasOwn(steps,event.key)) target=offsetDate(date,steps[event.key]);
      else if (event.key==='PageUp'||event.key==='PageDown') target=stepMonth(date,event.key==='PageUp'?-1:1);
      else return;
      event.preventDefault();
      goDate(target,true);
    });
    grid.addEventListener('click',event=>{
      const button=event.target.closest('[data-picker-date]');
      if (!button || input.disabled || button.getAttribute('aria-disabled')==='true') return;
      const date=button.dataset.pickerDate;
      input.value=formatDate(date,format);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
      input.dispatchEvent(new CustomEvent('datepicked',{bubbles:true,detail:date}));
      dayButton(date)?.focus();
    });
    if (!calendar.hidden) render();
  }
  function connectFields(root) {
    root.querySelectorAll('[data-date-field]').forEach(field=>connectPicker(field));
  }

  return {weekdays,validDate,formatDate,parseDate,weekRange,monthGrid,shiftMonth,weekend,monthLabel,dateLabel,dateField,connectPicker,connectFields};
});
