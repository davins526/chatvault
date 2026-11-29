import test from 'node:test';
import assert from 'node:assert/strict';
import {nextWeekly,DEFAULT_SETTINGS,safeSegment} from '../dist/model.js';
test('Sunday 20:00 picks nearest next Sunday',()=>{
 const d=new Date(2026,10,1,18,0);const next=new Date(nextWeekly(d,DEFAULT_SETTINGS));
 assert.equal(next.getDay(),0);assert.equal(next.getHours(),20);assert.equal(next.getDate(),1);
});
test('Sunday 20:00 already passed picks next week',()=>{
 const d=new Date(2026,10,1,21,0);const next=new Date(nextWeekly(d,DEFAULT_SETTINGS));
 assert.equal(next.getDate(),8);
});
test('paths are sanitized',()=>{assert.equal(safeSegment('foo/bar?'), 'foo_bar_');});
test('Custom first backup date picks the selected date at 20:00',()=>{
 const cfg={...DEFAULT_SETTINGS,startDate:'2026-11-05'};
 const next=new Date(nextWeekly(new Date(2026,10,1,12,0),cfg));
 assert.equal(next.getDate(),5);assert.equal(next.getDay(),4);assert.equal(next.getHours(),20);
});
test('Custom date keeps a weekly schedule after first backup',()=>{
 const cfg={...DEFAULT_SETTINGS,startDate:'2026-11-05'};
 const next=new Date(nextWeekly(new Date(2026,10,6,21,0),cfg));
 assert.equal(next.getDate(),12);assert.equal(next.getHours(),20);
});
test('Selected date at 20:00 schedules following week',()=>{
 const cfg={...DEFAULT_SETTINGS,startDate:'2026-11-05'};
 const next=new Date(nextWeekly(new Date(2026,10,5,20,0),cfg));
 assert.equal(next.getDate(),12);
});
test('Invalid calendar date is rejected',()=>{
 assert.throws(()=>nextWeekly(new Date(),{...DEFAULT_SETTINGS,startDate:'2026-02-30'}),/Некорректная дата/);
});
