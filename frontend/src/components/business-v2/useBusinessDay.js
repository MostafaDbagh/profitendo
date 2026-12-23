import {useEffect, useMemo, useState} from 'react';

// A dashboard left open at midnight must move to the next local reporting day.
export default function useBusinessDay(timeZone) {
  const calendar=useMemo(()=>new Intl.DateTimeFormat('en-CA',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',
  }),[timeZone]);
  const [day,setDay]=useState(()=>calendar.format(new Date()));
  useEffect(()=>{
    let timer;
    function update(){
      clearTimeout(timer);
      const now=new Date();
      setDay(calendar.format(now));
      timer=setTimeout(update,60000-now.getTime()%60000);
    }
    update();
    window.addEventListener('focus',update);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',update);};
  },[calendar]);
  return day;
}
