import {displayDate, displayDay, displayTimestamp} from './displayDate';
import {formatBusinessDate} from './locale';

test.each(['mdy','ymd','dmy'])('Arabic overrides %s for display without changing document dates', format=>{
  expect(formatBusinessDate('2026-11-30',format,'ar')).toBe('30/11/2026');
  expect(displayDay('2026-02-03','ar')).toBe('03/02/2026');
  expect(displayDate('2026-02-03','ar',{timeZone:'America/New_York'})).toBe('03/02/2026');
});

test('Arabic timestamps use the requested timezone and preserve the time',()=>{
  const instant='2026-11-30T21:45:00Z';
  expect(displayTimestamp(instant,'ar-AE',{timeZone:'Asia/Dubai'})).toMatch(/^01\/12\/2026، .*1:45/);
  expect(displayDate(instant,'ar',{timeZone:'UTC'})).toBe('30/11/2026');
});
test('English dates keep the original format and options',()=>{
  expect(displayDay('2026-11-30','en')).toBe('2026-11-30');
  expect(formatBusinessDate('2026-11-30','mdy','en')).toBe('11/30/2026');
  const value='2026-01-01T02:30:00Z', options={dateStyle:'medium',timeZone:'UTC'};
  expect(displayDate(value,'en',options)).toBe(new Date(value).toLocaleDateString('en',options));
});
