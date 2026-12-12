function torus(nu,nv,R,r,tilt){
  const n=nu*nv, X=new Float64Array(n),Y=new Float64Array(n),Z=new Float64Array(n);
  const ct=Math.cos(tilt),st=Math.sin(tilt);
  for(let i=0;i<nu;i++){const a=2*Math.PI*i/nu,ca=Math.cos(a),sa=Math.sin(a);
    for(let j=0;j<nv;j++){const b=2*Math.PI*j/nv,rr=R+r*Math.cos(b),z0=r*Math.sin(b);
      const k=i*nv+j; X[k]=rr*ca; const y0=rr*sa; Y[k]=y0*ct-z0*st; Z[k]=y0*st+z0*ct;}}
  const F=2*nu*nv, T=new Int32Array(F*3);
  const at=(i,j)=>((i%nu)+nu)%nu*nv+(((j%nv)+nv)%nv);
  let p=0;
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
    T[p++]=at(i,j);T[p++]=at(i+1,j);T[p++]=at(i+1,j+1);
    T[p++]=at(i,j);T[p++]=at(i+1,j+1);T[p++]=at(i,j+1);}
  return {X,Y,Z,T,nv:n,nf:F};}

// weld on exact equality; drop triangles with a repeated INDEX afterwards
function weld(m){
  const key=new Map(), remap=new Int32Array(m.nv); let out=0;
  const X=new Float64Array(m.nv),Y=new Float64Array(m.nv),Z=new Float64Array(m.nv);
  for(let i=0;i<m.nv;i++){const k=`${m.X[i]},${m.Y[i]},${m.Z[i]}`;
    let n=key.get(k); if(n===undefined){n=out++;key.set(k,n);X[n]=m.X[i];Y[n]=m.Y[i];Z[n]=m.Z[i];}
    remap[i]=n;}
  const T=new Int32Array(m.nf*3); let f=0,dropped=0;
  for(let t=0;t<m.nf;t++){const a=remap[m.T[t*3]],b=remap[m.T[t*3+1]],c=remap[m.T[t*3+2]];
    if(a===b||b===c||c===a){dropped++;continue;}
    T[f*3]=a;T[f*3+1]=b;T[f*3+2]=c;f++;}
  return {X,Y,Z,T:T.subarray(0,f*3),nv:out,nf:f,dropped};}

// facing pass with NUMERIC edge keys
function silDir(m){
  const {X,Y,T,nf}=m;
  const front=new Uint8Array(nf);
  for(let t=0;t<nf;t++){const a=T[t*3],b=T[t*3+1],c=T[t*3+2];
    front[t]=((X[b]-X[a])*(Y[c]-Y[a])-(Y[b]-Y[a])*(X[c]-X[a]))>0?1:0;}
  const S=2097152; // 2^21
  const seen=new Map(); const seg=[];
  for(let t=0;t<nf;t++){const v=[T[t*3],T[t*3+1],T[t*3+2]];
    for(let e=0;e<3;e++){const x=v[e],y=v[(e+1)%3];
      const k=x<y?x*S+y:y*S+x;
      const o=seen.get(k);
      if(o===undefined){seen.set(k,t*4+e);}
      else{ const ot=(o/4)|0;
        if(front[ot]!==front[t]){ const f=front[ot]?ot:t;
          const fv=[T[f*3],T[f*3+1],T[f*3+2]];
          let fe=-1; for(let q=0;q<3;q++){const p=fv[q],r=fv[(q+1)%3];
            if((p===x&&r===y)||(p===y&&r===x)){fe=q;break;}}
          const p=fv[fe],r=fv[(fe+1)%3];
          seg.push(X[p],Y[p],X[r],Y[r]); }
        seen.delete(k);} }}
  return new Float64Array(seg);}

function scanline(seg,N){
  const E=seg.length/4;
  let y0=Infinity,y1=-Infinity;
  for(let i=0;i<E;i++){const a=seg[i*4+1],b=seg[i*4+3];
    if(a<y0)y0=a; if(b<y0)y0=b; if(a>y1)y1=a; if(b>y1)y1=b;}
  const dy=(y1-y0)/N; let nonzero=0;
  const xs=new Float64Array(E), dir=new Int8Array(E), idx=new Int32Array(E);
  for(let k=0;k<N;k++){const y=y0+(k+0.5)*dy; let c=0;
    for(let i=0;i<E;i++){const ay=seg[i*4+1],by=seg[i*4+3];
      if((ay<=y)===(by<=y))continue;
      xs[c]=seg[i*4]+(seg[i*4+2]-seg[i*4])*(y-ay)/(by-ay); dir[c]=by>ay?1:-1; idx[c]=c; c++;}
    const ord=Array.prototype.slice.call(idx.subarray(0,c)).sort((p,q)=>xs[p]-xs[q]);
    let w=0;
    for(let i=0;i<c-1;i++){w+=dir[ord[i]]; if(w!==0)nonzero+=xs[ord[i+1]]-xs[ord[i]];}}
  return nonzero*dy;}


// Is the weld cost intrinsic, or is it the string key? Sort an index array by
// (x,y,z) and group equal runs -- same exact-equality semantics, no allocation.
function weldSorted(m){
  const n=m.nv, ord=new Int32Array(n); for(let i=0;i<n;i++)ord[i]=i;
  const A=Array.prototype.slice.call(ord);
  A.sort((p,q)=> m.X[p]-m.X[q] || m.Y[p]-m.Y[q] || m.Z[p]-m.Z[q]);
  const remap=new Int32Array(n);
  const X=new Float64Array(n),Y=new Float64Array(n),Z=new Float64Array(n);
  let out=0;
  for(let i=0;i<n;i++){const v=A[i];
    if(i>0){const u=A[i-1];
      if(m.X[v]===m.X[u]&&m.Y[v]===m.Y[u]&&m.Z[v]===m.Z[u]){remap[v]=out-1;continue;}}
    X[out]=m.X[v];Y[out]=m.Y[v];Z[out]=m.Z[v];remap[v]=out;out++;}
  const T=new Int32Array(m.nf*3); let f=0,dropped=0;
  for(let t=0;t<m.nf;t++){const a=remap[m.T[t*3]],b=remap[m.T[t*3+1]],c=remap[m.T[t*3+2]];
    if(a===b||b===c||c===a){dropped++;continue;}
    T[f*3]=a;T[f*3+1]=b;T[f*3+2]=c;f++;}
  return {X,Y,Z,T:T.subarray(0,f*3),nv:out,nf:f,dropped};}


const med=a=>a.slice().sort((x,y)=>x-y)[a.length>>1];
function bench(m0,reps){
  const w=[],f=[],c=[];
  for(let i=0;i<reps;i++){
    let t=performance.now(); const m=weldSorted(m0); w.push(performance.now()-t);
    t=performance.now(); const seg=silDir(m); f.push(performance.now()-t);
    t=performance.now(); scanline(seg,2000); c.push(performance.now()-t);
    if(i===reps-1) return {w:med(w),f:med(f),c:med(c),segs:seg.length/4,nf:m.nf};}
}
// warm up the JIT
bench(torus(96,48,6,2,0.6),3);

console.log("SILHOUETTE COST AT SCALE — median of 5, sorted weld, N=2000, tilt 0.6\n");
console.log("       tris    segs    weld   facing  scanline    TOTAL   scanline share");
for(const [nu,nv] of [[48,24],[192,96],[384,192],[768,384],[1200,600],[1600,800]]){
  const m0=torus(nu,nv,6,2,0.6);
  const r=bench(m0,5); const tot=r.w+r.f+r.c;
  console.log(`  ${String(r.nf).padStart(9)} ${String(r.segs).padStart(7)} ${r.w.toFixed(0).padStart(6)}ms ${r.f.toFixed(0).padStart(7)}ms ${r.c.toFixed(0).padStart(8)}ms ${tot.toFixed(0).padStart(7)}ms ${(r.c/tot*100).toFixed(0).padStart(12)}%`);
}
console.log("\n   for scale: the FOLD was 390 ms on a 1,984-triangle sphere.");
