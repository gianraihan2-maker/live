(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.CiomyCarryoverEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const number=value=>Math.max(0,Number(value)||0);
  function computeCarryoverSeries(options={}){
    const rows=Array.isArray(options.rows)?options.rows:[];
    const today=String(options.today||'');
    const baseGmv=number(options.baseGmv);
    const baseDurationMinutes=number(options.baseDurationMinutes);
    let carryGmv=number(options.initialCarryGmv);
    let carryDurationMinutes=number(options.initialCarryDurationMinutes);
    return rows.map(source=>{
      const date=String(source?.date||'');
      const eligible=Boolean(source?.eligible);
      const actualGmv=number(source?.actualGmv);
      const actualDurationMinutes=number(source?.actualDurationMinutes);
      const carryInGmv=eligible?carryGmv:0;
      const carryInDurationMinutes=eligible?carryDurationMinutes:0;
      const effectiveGmvTarget=eligible?baseGmv+carryGmv:0;
      const effectiveDurationTargetMinutes=eligible?baseDurationMinutes+carryDurationMinutes:0;
      const currentGmvGap=eligible?Math.max(0,effectiveGmvTarget-actualGmv):0;
      const currentDurationGapMinutes=eligible?Math.max(0,effectiveDurationTargetMinutes-actualDurationMinutes):0;
      const isCompleted=eligible&&Boolean(today)&&date<today;
      if(isCompleted){
        carryGmv=currentGmvGap;
        carryDurationMinutes=currentDurationGapMinutes;
      }else if(eligible){
        // Carry yang sudah ada dialokasikan satu kali ke hari aktif/berikutnya.
        // Kekurangan pada hari yang belum selesai belum menjadi carry baru.
        carryGmv=0;
        carryDurationMinutes=0;
      }
      return {
        ...source,date,eligible,baseGmv,baseDurationMinutes,actualGmv,actualDurationMinutes,
        carryInGmv,carryInDurationMinutes,effectiveGmvTarget,effectiveDurationTargetMinutes,
        currentGmvGap,currentDurationGapMinutes,isCompleted
      };
    });
  }
  return {computeCarryoverSeries};
});
