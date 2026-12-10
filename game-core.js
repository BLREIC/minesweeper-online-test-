/* ============================================================
   Minesweeper shared core (server + client)
   UMD: Node module.exports / browser global MSCore
   Used by server.js (require) and public/index.html (script src)
   ============================================================ */
(function(root){
  function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;var t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
  function makeNeighbors(rows,cols){
    var nb=new Array(rows*cols),dirs=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
    for(var r=0;r<rows;r++)for(var c=0;c<cols;c++){var a=[];for(var d=0;d<8;d++){var nr=r+dirs[d][0],nc=c+dirs[d][1];if(nr>=0&&nr<rows&&nc>=0&&nc<cols)a.push(nr*cols+nc);}nb[r*cols+c]=a;}
    return nb;
  }
  function computeNumbers(mine,rows,cols,nb){
    var N=rows*cols,num=new Int8Array(N);
    for(var i=0;i<N;i++){ if(mine[i]){num[i]=-1;continue;} var k=0,a=nb[i]; for(var j=0;j<a.length;j++) if(mine[a[j]])k++; num[i]=k; }
    return num;
  }
  function placeMinesSeeded(rows,cols,mines,startIdx,nb,rand){
    var N=rows*cols,forbidden=new Uint8Array(N);
    forbidden[startIdx]=1;
    var na=nb[startIdx]; for(var q=0;q<na.length;q++) forbidden[na[q]]=1;
    var cand=[]; for(var i=0;i<N;i++) if(!forbidden[i]) cand.push(i);
    for(var s=cand.length-1;s>0;s--){ var j=Math.floor(rand()*(s+1)); var tmp=cand[s];cand[s]=cand[j];cand[j]=tmp; }
    var mine=new Uint8Array(N); var m=Math.min(mines,cand.length);
    for(var t=0;t<m;t++) mine[cand[t]]=1;
    return mine;
  }
  function revealCascade(mine,num,revealed,idx,nb){
    if(revealed[idx]) return {list:[],hitMine:false};
    if(mine[idx]){ revealed[idx]=1; return {list:[idx],hitMine:true}; }
    var stack=[idx],list=[];
    while(stack.length){
      var cur=stack.pop();
      if(revealed[cur]) continue;
      revealed[cur]=1; list.push(cur);
      if(num[cur]===0){ var a=nb[cur]; for(var k=0;k<a.length;k++){ var nn=a[k]; if(!revealed[nn]) stack.push(nn); } }
    }
    return {list:list,hitMine:false};
  }
  function applyChord(mine,num,revealed,flagged,idx,nb){
    if(!revealed[idx]) return {list:[],hitMine:false,mineIdx:-1};
    var n=num[idx]; if(n<=0) return {list:[],hitMine:false,mineIdx:-1};
    var flags=0,a=nb[idx];
    for(var k=0;k<a.length;k++) if(flagged[a[k]]) flags++;
    if(flags!==n) return {list:[],hitMine:false,mineIdx:-1};
    var list=[],hitMine=false,mineIdx=-1;
    for(var j=0;j<a.length;j++){ var nn=a[j]; if(revealed[nn]||flagged[nn]) continue;
      if(mine[nn]){ hitMine=true; mineIdx=nn; revealed[nn]=1; list.push(nn); break; }
      var res=revealCascade(mine,num,revealed,nn,nb); for(var x=0;x<res.list.length;x++) list.push(res.list[x]);
    }
    return {list:list,hitMine:hitMine,mineIdx:mineIdx};
  }
  function countRevealedSafe(revealed,mine){ var c=0,N=revealed.length; for(var i=0;i<N;i++) if(revealed[i]&&!mine[i]) c++; return c; }

  function enumForced(constraints,cap){
    var cellSet={},all=[]; for(var i=0;i<constraints.length;i++){var cc=constraints[i].cells;for(var k=0;k<cc.length;k++){if(!cellSet[cc[k]]){cellSet[cc[k]]=1;all.push(cc[k]);}}}
    var m=all.length,local={}; for(var z=0;z<m;z++) local[all[z]]=z;
    var clist=constraints.map(function(c){return {cells:c.cells.map(function(x){return local[x];}),count:c.count};});
    var parent=new Array(m); for(var pp=0;pp<m;pp++) parent[pp]=pp;
    function find(a){while(parent[a]!==a){parent[a]=parent[parent[a]];a=parent[a];}return a;}
    function uni(a,b){a=find(a);b=find(b);if(a!==b)parent[a]=b;}
    for(var c2=0;c2<clist.length;c2++){var cs=clist[c2].cells;for(var q2=1;q2<cs.length;q2++)uni(cs[0],cs[q2]);}
    var comps={}; for(var i2=0;i2<m;i2++){var rt=find(i2);(comps[rt]=comps[rt]||[]).push(i2);}
    var forcedSafe=[],forcedMine=[],total=0;
    for(var key in comps){ var compCells=comps[key],compSet={}; for(var e=0;e<compCells.length;e++)compSet[compCells[e]]=1;
      var compCL=clist.filter(function(c){return c.cells.every(function(x){return compSet[x];});});
      var l2={}; compCells.forEach(function(x,i){l2[x]=i;});
      var mm=compCells.length, cc=compCL.map(function(c){return {cells:c.cells.map(function(x){return l2[x];}),count:c.count};});
      var cellCons=[]; for(var q3=0;q3<mm;q3++)cellCons.push([]);
      cc.forEach(function(c,ci){for(var li=0;li<c.cells.length;li++)cellCons[c.cells[li]].push(ci);});
      var cnt=new Array(mm).fill(0),sol=0,nodes=0,overflow=false;
      var assigned=new Array(mm).fill(-1),conRemain=cc.map(function(c){return c.count;}),conUn=cc.map(function(c){return c.cells.length;});
      (function rec(k){
        if(overflow) return; nodes++; total++;
        if(nodes>cap||total>cap*4){overflow=true;return;}
        if(k===mm){ sol++; for(var i4=0;i4<mm;i4++) if(assigned[i4]===1) cnt[i4]++; return; }
        for(var vi=0;vi<2;vi++){ var val=vi===0?1:0,ok=true;
          for(var ci2=0;ci2<cellCons[k].length;ci2++){ var cidx=cellCons[k][ci2];
            if(val===1){ if(conRemain[cidx]-1<0){ok=false;break;} }
            else { if(conRemain[cidx]>conUn[cidx]-1){ok=false;break;} } }
          if(!ok) continue;
          assigned[k]=val; for(var a2=0;a2<cellCons[k].length;a2++){var ci3=cellCons[k][a2];if(val===1)conRemain[ci3]--;conUn[ci3]--;}
          rec(k+1);
          for(var b2=0;b2<cellCons[k].length;b2++){var ci4=cellCons[k][b2];if(val===1)conRemain[ci4]++;conUn[ci4]++;}
          assigned[k]=-1; if(overflow) return;
        }
      })(0);
      if(overflow) return {overflow:true};
      if(sol===0) return {overflow:true};
      for(var r3=0;r3<mm;r3++){ var cellIdx=all[compCells[r3]]; if(cnt[r3]===0) forcedSafe.push(cellIdx); else if(cnt[r3]===sol) forcedMine.push(cellIdx); }
    }
    return {overflow:false,forcedSafe:forcedSafe,forcedMine:forcedMine};
  }
  function solveLogic(mine,rows,cols,totalMines,fr,fc,nb,opts){
    opts=opts||{}; var useEnum=opts.useEnum!==false, enumCap=opts.enumCap||20000;
    var N=rows*cols,num=computeNumbers(mine,rows,cols,nb);
    var revealed=new Uint8Array(N),flagged=new Uint8Array(N),revealedSafe=0,totalSafe=N-totalMines;
    (function(){ var st=[[fr,fc]]; while(st.length){ var p=st.pop(),idx=p[0]*cols+p[1]; if(revealed[idx])continue; revealed[idx]=1; if(num[idx]!==-1)revealedSafe++; if(num[idx]===0){var a=nb[idx];for(var k=0;k<a.length;k++)if(!revealed[a[k]])st.push([Math.floor(a[k]/cols),a[k]%cols]);}}})();
    function revealCells(list){ var st=list.slice(); while(st.length){ var idx=st.pop(); if(revealed[idx])continue; revealed[idx]=1; if(num[idx]!==-1)revealedSafe++; if(num[idx]===0){var a=nb[idx];for(var k=0;k<a.length;k++)if(!revealed[a[k]])st.push(a[k]);}}}
    for(var iter=0;iter<200000;iter++){
      if(revealedSafe>=totalSafe) return {solved:true};
      var cons=[],safeS={},mineS={};
      for(var idx2=0;idx2<N;idx2++){ if(!revealed[idx2])continue; var v=num[idx2]; if(v<=0)continue; var unk=[],km=0,a2=nb[idx2];
        for(var k2=0;k2<a2.length;k2++){var nidx=a2[k2]; if(flagged[nidx])km++; else if(!revealed[nidx])unk.push(nidx);} if(!unk.length)continue; var rem=v-km;
        if(rem<=0){for(var u1=0;u1<unk.length;u1++)safeS[unk[u1]]=1;} else if(rem>=unk.length){for(var u2=0;u2<unk.length;u2++)mineS[unk[u2]]=1;} else cons.push({cells:unk,count:rem});
      }
      var prog=false;
      var mk=Object.keys(mineS); if(mk.length||Object.keys(safeS).length){ for(var mi=0;mi<mk.length;mi++){var u=mk[mi]|0; if(!flagged[u]&&!revealed[u]){flagged[u]=1;prog=true;}} var rl=Object.keys(safeS).map(Number).filter(function(u){return !flagged[u]&&!revealed[u];}); if(rl.length){revealCells(rl);prog=true;} if(prog)continue; }
      var brk=false;
      for(var ci=0;ci<cons.length&&!brk;ci++){ for(var cj=0;cj<cons.length;cj++){ if(ci===cj)continue; var A=cons[ci],B=cons[cj]; if(A.cells.length>=B.cells.length)continue; var setB={};for(var sb=0;sb<B.cells.length;sb++)setB[B.cells[sb]]=1; var sub=true;for(var sa=0;sa<A.cells.length;sa++)if(!setB[A.cells[sa]]){sub=false;break;} if(!sub)continue; var setA={};for(var saa=0;saa<A.cells.length;saa++)setA[A.cells[saa]]=1; var diff=B.cells.filter(function(x){return !setA[x];}); var rd=B.count-A.count; if(rd===0){for(var dd=0;dd<diff.length;dd++)safeS[diff[dd]]=1;} else if(rd===diff.length){for(var dm=0;dm<diff.length;dm++)mineS[diff[dm]]=1;} else continue; var mk2=Object.keys(mineS);for(var m2=0;m2<mk2.length;m2++){var uu=mk2[m2]|0;if(!flagged[uu]&&!revealed[uu]){flagged[uu]=1;prog=true;}} var rl2=Object.keys(safeS).map(Number).filter(function(u){return !flagged[u]&&!revealed[u];}); if(rl2.length){revealCells(rl2);prog=true;} brk=true; break; } }
      if(prog)continue;
      if(useEnum&&cons.length){ var res=enumForced(cons,enumCap); if(res.overflow)return {solved:false}; var changed=false; for(var fs=0;fs<res.forcedSafe.length;fs++){var us=res.forcedSafe[fs]; if(!flagged[us]&&!revealed[us]){safeS[us]=1;changed=true;}} for(var fm=0;fm<res.forcedMine.length;fm++){var um=res.forcedMine[fm]; if(!flagged[um]&&!revealed[um]){mineS[um]=1;changed=true;}} if(changed){ var mk3=Object.keys(mineS);for(var m3=0;m3<mk3.length;m3++){var uv=mk3[m3]|0;if(!flagged[uv]&&!revealed[uv])flagged[uv]=1;} var rl3=Object.keys(safeS).map(Number).filter(function(u){return !flagged[u]&&!revealed[u];}); if(rl3.length)revealCells(rl3); continue; } }
      return {solved:false};
    }
    return {solved:false};
  }

  function generateClassicBoard(rows,cols,mines,startIdx,seed,nb){
    nb=nb||makeNeighbors(rows,cols);
    var rand=mulberry32(seed>>>0);
    var mine=placeMinesSeeded(rows,cols,mines,startIdx,nb,rand);
    return {mine:mine,num:computeNumbers(mine,rows,cols,nb)};
  }
  function generateLogicBoard(rows,cols,mines,startIdx,seed,nb){
    nb=nb||makeNeighbors(rows,cols);
    var fr=Math.floor(startIdx/cols),fc=startIdx%cols;
    for(var a=0;a<500;a++){
      var rand=mulberry32(((seed>>>0)+a*2654435761)>>>0);
      var mine=placeMinesSeeded(rows,cols,mines,startIdx,nb,rand);
      if(solveLogic(mine,rows,cols,mines,fr,fc,nb,{useEnum:false}).solved) return {mine:mine,num:computeNumbers(mine,rows,cols,nb)};
    }
    for(var b=0;b<8000;b++){
      var rand2=mulberry32(((seed>>>0)+0x9e3779b9+b*2654435761)>>>0);
      var mine2=placeMinesSeeded(rows,cols,mines,startIdx,nb,rand2);
      if(solveLogic(mine2,rows,cols,mines,fr,fc,nb,{useEnum:true,enumCap:20000}).solved) return {mine:mine2,num:computeNumbers(mine2,rows,cols,nb)};
    }
    var rand3=mulberry32((seed>>>0)>>>0);
    var mine3=placeMinesSeeded(rows,cols,mines,startIdx,nb,rand3);
    return {mine:mine3,num:computeNumbers(mine3,rows,cols,nb)};
  }
  function generateBoard(gameplay,rows,cols,mines,startIdx,seed){
    var nb=makeNeighbors(rows,cols);
    if(gameplay==='logic') return generateLogicBoard(rows,cols,mines,startIdx,seed,nb);
    return generateClassicBoard(rows,cols,mines,startIdx,seed,nb);
  }

  var MSCore={mulberry32:mulberry32,makeNeighbors:makeNeighbors,computeNumbers:computeNumbers,placeMinesSeeded:placeMinesSeeded,revealCascade:revealCascade,applyChord:applyChord,countRevealedSafe:countRevealedSafe,solveLogic:solveLogic,generateClassicBoard:generateClassicBoard,generateLogicBoard:generateLogicBoard,generateBoard:generateBoard};
  root.MSCore=MSCore;
  if(typeof module!=='undefined'&&module.exports) module.exports=MSCore;
})(typeof globalThis!=='undefined'?globalThis:this);
