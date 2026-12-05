'use strict';

const css='.department-instructions{margin-top:8px;break-inside:auto}.department-instructions table{width:100%;table-layout:fixed}.department-instructions tr{break-inside:auto}.department-instructions thead{display:table-header-group}.department-instructions td{white-space:pre-wrap;overflow-wrap:anywhere}.department-instructions td:first-child{font-weight:600}';

function table(snapshot,esc,heading='h2'){
 const filled=(snapshot.departmentInstructions||[]).filter(row=>row.name.trim()&&row.note.trim());
 if(!filled.length)return '';
 return `<section class="department-instructions"><${heading}>Special Instructions by Department</${heading}>
 <table><colgroup><col style="width:25%"><col style="width:75%"></colgroup>
 <thead><tr><th scope="col">Department</th><th scope="col">Notes</th></tr></thead>
 <tbody>${filled.map(row=>`<tr><td>${esc(row.name)}</td><td>${esc(row.note)}</td></tr>`).join('')}</tbody></table></section>`;
}

module.exports={css,table};
