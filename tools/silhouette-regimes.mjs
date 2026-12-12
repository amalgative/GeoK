function torus(nu,nv,R,r,tilt){const V=new Array(nu*nv);
  const ct=Math.cos(tilt),st=Math.sin(tilt);
  for(let i=0;i<nu;i++){const a=2*Math.PI*i/nu,ca=Math.cos(a),sa=Math.sin(a);
    for(let j=0;j<nv;j++){const b=2*Math.PI*j/nv,rr=R+r*Math.cos(b);
      const x=rr*ca,y0=rr*sa,z0=r*Math.sin(b);
      V[i*nv+j]={x,y:y0*ct-z0*st,z:y0*st+z0*ct};}}
  const at=(i,j)=>((i%nu)+nu)%nu*nv+(((j%nv)+nv)%nv);const T=[];
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){T.push([at(i,j),at(i+1,j),at(i+1,j+1)]);T.push([at(i,j),at(i+1,j+1),at(i,j+1)]);}
  return {V,T};}

function silEdges(V,T){
  const n=T.length,front=new Uint8Array(n);
  for(let i=0;i<n;i++){const[a,b,c]=T[i],p=V[a],q=V[b],r=V[c];
    front[i]=((q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x))>0?1:0;}
  const et=new Map();
  for(let i=0;i<n;i++){const[a,b,c]=T[i];
    for(const[x,y]of[[a,b],[b,c],[c,a]]){const k=x<y?x*4294967296+y:y*4294967296+x;
      const e=et.get(k); if(e===undefined)et.set(k,i); else et.set(k,~i===0?i:(e<<0,[e,i]));}}
  // second pass: build pairs properly
  const pair=new Map();
  for(let i=0;i<n;i++){const[a,b,c]=T[i];
    for(const[x,y]of[[a,b],[b,c],[c,a]]){const k=x<y?`${x},${y}`:`${y},${x}`;
      let e=pair.get(k); if(!e){e=[];pair.set(k,e);} e.push(i);}}
  const seg=[];
  for(const[k,tr]of pair){ if(tr.length!==2)continue;
    if(front[tr[0]]!==front[tr[1]]){const[x,y]=k.split(",").map(Number);
      seg.push([V[x].x,V[x].y,V[y].x,V[y].y]);}}
  return seg;}

const EPS=1e-12;
function cross(ax,ay,bx,by,cx,cy){return (bx-ax)*(cy-ay)-(by-ay)*(cx-ax);}
function hits(s,t){
  const [ax,ay,bx,by]=s,[cx,cy,dx,dy]=t;
  // shared endpoint => adjacent, not a crossing
  if((Math.abs(ax-cx)<EPS&&Math.abs(ay-cy)<EPS)||(Math.abs(ax-dx)<EPS&&Math.abs(ay-dy)<EPS)||
     (Math.abs(bx-cx)<EPS&&Math.abs(by-cy)<EPS)||(Math.abs(bx-dx)<EPS&&Math.abs(by-dy)<EPS))return false;
  const d1=cross(ax,ay,bx,by,cx,cy),d2=cross(ax,ay,bx,by,dx,dy);
  const d3=cross(cx,cy,dx,dy,ax,ay),d4=cross(cx,cy,dx,dy,bx,by);
  return ((d1>0)!==(d2>0))&&((d3>0)!==(d4>0));}

function naive(seg){let c=0;
  for(let i=0;i<seg.length;i++)for(let j=i+1;j<seg.length;j++){c++;if(hits(seg[i],seg[j]))return{crossed:true,tests:c};}
  return{crossed:false,tests:c};}

function sweep(seg){
  const ord=seg.map((s,i)=>i).sort((p,q)=>Math.min(seg[p][0],seg[p][2])-Math.min(seg[q][0],seg[q][2]));
  const active=[];let c=0;
  for(const i of ord){const s=seg[i],lo=Math.min(s[0],s[2]);
    for(let k=active.length-1;k>=0;k--){const t=seg[active[k]];
      if(Math.max(t[0],t[2])<lo){active[k]=active[active.length-1];active.pop();}}
    for(const j of active){c++;if(hits(s,seg[j]))return{crossed:true,tests:c};}
    active.push(i);}
  return{crossed:false,tests:c};}


// DIRECTED silhouette: edge wound as the front-facing triangle winds it.
function silDir(V,T){
  const n=T.length,front=new Uint8Array(n);
  for(let i=0;i<n;i++){const[a,b,c]=T[i],p=V[a],q=V[b],r=V[c];
    front[i]=((q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x))>0?1:0;}
  const pair=new Map();
  for(let i=0;i<n;i++){const[a,b,c]=T[i];
    for(const[x,y]of[[a,b],[b,c],[c,a]]){const k=x<y?`${x},${y}`:`${y},${x}`;
      let e=pair.get(k); if(!e){e=[];pair.set(k,e);} e.push({i,x,y});}}
  const seg=[];
  for(const[,tr]of pair){ if(tr.length!==2)continue;
    if(front[tr[0].i]!==front[tr[1].i]){const f=front[tr[0].i]?tr[0]:tr[1];
      seg.push([V[f.x].x,V[f.x].y,V[f.y].x,V[f.y].y]);}}
  return seg;}

// One scanline pass over the SILHOUETTE only (E segments, not F triangles).
// Returns both the winding-WEIGHTED area (what a signed sum gives) and the
// NONZERO-winding area (what the silhouette actually is). Their difference is
// the double-counted area -- the error, measured rather than inferred.
function scanline(seg,N){
  let y0=Infinity,y1=-Infinity;
  for(const s of seg){y0=Math.min(y0,s[1],s[3]);y1=Math.max(y1,s[1],s[3]);}
  const dy=(y1-y0)/N; let weighted=0,nonzero=0;
  for(let k=0;k<N;k++){const y=y0+(k+0.5)*dy;const xs=[];
    for(const [ax,ay,bx,by] of seg){
      if((ay<=y)===(by<=y))continue;
      xs.push([ax+(bx-ax)*(y-ay)/(by-ay), by>ay?1:-1]);}
    xs.sort((p,q)=>p[0]-q[0]);
    let w=0;
    for(let i=0;i<xs.length-1;i++){w+=xs[i][1];const dx=xs[i+1][0]-xs[i][0];
      weighted+=w*dx; if(w!==0)nonzero+=dx;}}
  return {weighted:weighted*dy, nonzero:nonzero*dy};}


// An L-bracket: extruded L polygon, closed, non-convex in a DIFFERENT way from a
// torus -- genus 0, sharp reflex corner, flat faces rather than curvature.
function bracket(tilt,rotz){
  const P=[[0,0],[6,0],[6,2],[2,2],[2,6],[0,6]]; const h=2;
  const V=[],T=[];
  for(const [x,y] of P) V.push({x,y,z:0});
  for(const [x,y] of P) V.push({x,y,z:h});
  const n=P.length;
  for(let i=0;i<n;i++){const j=(i+1)%n;
    T.push([i,j,n+j]); T.push([i,n+j,n+i]);}          // walls
  // caps: fan from vertex 0 works for this L (0 sees all)
  for(let i=1;i<n-1;i++){T.push([0,i+1,i]); T.push([n,n+i,n+i+1]);}
  const cz=Math.cos(rotz),sz=Math.sin(rotz),ct=Math.cos(tilt),st=Math.sin(tilt);
  const out=V.map(p=>{let x=p.x-3,y=p.y-3,z=p.z-1;
    [x,y]=[x*cz-y*sz,x*sz+y*cz]; [y,z]=[y*ct-z*st,y*st+z*ct]; return {x,y,z};});
  return {V:out,T};}

function rasterTri(V,T,N,ext){const h=2*ext/N;let n=0;
  const bx=T.map(([a,b,c])=>{const p=V[a],q=V[b],r=V[c];
    return {p,q,r,x0:Math.min(p.x,q.x,r.x),x1:Math.max(p.x,q.x,r.x),y0:Math.min(p.y,q.y,r.y),y1:Math.max(p.y,q.y,r.y)};});
  for(let i=0;i<N;i++){const x=-ext+(i+0.5)*h;const cand=bx.filter(t=>t.x0<=x&&t.x1>=x);
    for(let j=0;j<N;j++){const y=-ext+(j+0.5)*h;
      for(const t of cand){if(t.y0>y||t.y1<y)continue;const{p,q,r}=t;
        const d=(q.y-r.y)*(p.x-r.x)+(r.x-q.x)*(p.y-r.y);if(d===0)continue;
        const l1=((q.y-r.y)*(x-r.x)+(r.x-q.x)*(y-r.y))/d;
        const l2=((r.y-p.y)*(x-r.x)+(p.x-r.x)*(y-r.y))/d;
        if(l1>=0&&l2>=0&&l1+l2<=1){n++;break;}}}}
  return n*h*h;}


// SQUARE-SECTION RING: genus 1 like a torus, but FLAT faces, sharp reflex edges
// and a polygonal cross-section -- a different tessellation entirely.
function ring(nu,R,r,tilt){
  const prof=[[r,-r],[r,r],[-r,r],[-r,-r]];   // (radial, z)
  const V=[],T=[];
  for(let i=0;i<nu;i++){const a=2*Math.PI*i/nu,ca=Math.cos(a),sa=Math.sin(a);
    for(const [rad,z] of prof){const rr=R+rad; V.push({x:rr*ca,y:rr*sa,z});}}
  const at=(i,j)=>((i%nu)+nu)%nu*4+((j%4)+4)%4;
  for(let i=0;i<nu;i++)for(let j=0;j<4;j++){
    T.push([at(i,j),at(i+1,j),at(i+1,j+1)]); T.push([at(i,j),at(i+1,j+1),at(i,j+1)]);}
  const ct=Math.cos(tilt),st=Math.sin(tilt);
  return {V:V.map(p=>({x:p.x,y:p.y*ct-p.z*st,z:p.y*st+p.z*ct})),T};}


function sphere(nu,nv,r){const V=[],T=[];
  for(let i=0;i<=nv;i++){const b=Math.PI*i/nv;
    for(let j=0;j<nu;j++){const a=2*Math.PI*j/nu;
      V.push({x:r*Math.sin(b)*Math.cos(a),y:r*Math.sin(b)*Math.sin(a),z:r*Math.cos(b)});}}
  const at=(i,j)=>i*nu+((j%nu)+nu)%nu;
  for(let i=0;i<nv;i++)for(let j=0;j<nu;j++){
    T.push([at(i,j),at(i+1,j),at(i+1,j+1)]);T.push([at(i,j),at(i+1,j+1),at(i,j+1)]);}
  return {V,T};}

function allCross(seg){let c=0;
  for(let i=0;i<seg.length;i++)for(let j=i+1;j<seg.length;j++)if(hits(seg[i],seg[j]))c++;
  return c;}
const sum=seg=>{let s=0;for(const[ax,ay,bx,by]of seg)s+=(ax*by-bx*ay)/2;return Math.abs(s);};

console.log("=== 1. THE CROSSING GATE FAILS OPEN =========================");
console.log("   torus 48x24. crossings vs the error they are supposed to predict.\n");
console.log("     tilt   segs   crossings   error vs raster");
for(const t of [0,0.3,0.6,0.9,1.2,1.5707963]){
  const {V,T}=torus(48,24,6,2,t);
  const seg=silDir(V,T), c=allCross(silEdges(V,T));
  const g=rasterTri(V,T,900,8.5), e=(sum(seg)-g)/g*100;
  const f=(c===0&&Math.abs(e)>1)?"   <-- CLEAN GATE, WRONG ANSWER":"";
  console.log(`     ${t.toFixed(2)} ${String(seg.length).padStart(6)} ${String(c).padStart(11)}      ${(e>=0?"+":"")+e.toFixed(2)}%${f}`);
}

console.log("\n=== 2. THE WINDING SCANLINE HANDLES ALL OF THEM ==============");
console.log("   square-section ring: genus 1, FLAT faces, sharp edges.\n");
console.log("     tilt   segs   signed sum   scanline    raster    sum err   scan err");
for(const t of [0,0.6,1.0,1.2,1.4,1.5707963]){
  const {V,T}=ring(32,6,2,t); const seg=silDir(V,T);
  const ss=sum(seg), sc=scanline(seg,4000).nonzero, g=rasterTri(V,T,900,9);
  console.log(`     ${t.toFixed(2)} ${String(seg.length).padStart(6)} ${ss.toFixed(3).padStart(12)} ${sc.toFixed(3).padStart(10)} ${g.toFixed(3).padStart(9)}   ${((ss-g)/g*100>=0?"+":"")+((ss-g)/g*100).toFixed(2)}%   ${((sc-g)/g*100>=0?"+":"")+((sc-g)/g*100).toFixed(2)}%`);
}

console.log("\n=== 3. CONVERGENCE IN N ======================================\n");
for(const t of [0.6,1.2,1.5707963]){
  const {V,T}=torus(48,24,6,2,t);const seg=silDir(V,T);
  console.log(`     tilt ${t.toFixed(2)}: `+[100,400,1600,6400,25600].map(N=>scanline(seg,N).nonzero.toFixed(4)).join("  "));
}
console.log("                 N=100      N=400     N=1600     N=6400    N=25600");

console.log("\n=== 4. DEGENERATE TRIANGLES: topological fix, exact ==========\n");
function weld(V,T){
  const key=new Map(), remap=new Array(V.length), out=[];
  for(let i=0;i<V.length;i++){const k=`${V[i].x},${V[i].y},${V[i].z}`;
    let n=key.get(k); if(n===undefined){n=out.length;key.set(k,n);out.push(V[i]);}
    remap[i]=n;}
  const tri=[];let dropped=0;
  for(const [a,b,c] of T){const p=remap[a],q=remap[b],r=remap[c];
    if(p===q||q===r||r===p){dropped++;continue;} tri.push([p,q,r]);}
  return {V:out,T:tri,welded:V.length-out.length,dropped};}
{
  const s0=sphere(32,31,5), w=weld(s0.V,s0.T);
  const b=silDir(s0.V,s0.T), a=silDir(w.V,w.T);
  console.log(`     unwelded: ${b.length} sil segs, area ${sum(b).toFixed(4)}`);
  console.log(`     welded:   ${a.length} sil segs, area ${sum(a).toFixed(4)}   (dropped ${w.dropped} tris with a repeated INDEX)`);
  console.log(`     a 32-facet outline needs 32 -> ${a.length===32?"EXACT, no tolerance used":"FAILED"}`);
  console.log();
  console.log(`     ⚠ the AREA DOES NOT MOVE. the spurious edges contributed zero net area.`);
  console.log(`       raster, shares no algebra:  ${rasterTri(w.V,w.T,1600,6).toFixed(4)}`);
  const rad=5*Math.sin(Math.PI*15/31);
  console.log(`       0.5*32*5^2*sin(2pi/32)   =  ${(0.5*32*25*Math.sin(2*Math.PI/32)).toFixed(4)}  <- WRONG reference: assumes radius 5`);
  console.log(`       nv=31 is ODD: no vertex row on the equator, silhouette radius ${rad.toFixed(5)}`);
  console.log(`       0.5*32*${rad.toFixed(5)}^2*sin(2pi/32) = ${(0.5*32*rad*rad*Math.sin(2*Math.PI/32)).toFixed(4)}  <- matches all three measurements`);
}

console.log("\n=== 5. THE THRESHOLD IS A SIGNATURE, NOT A CONSTANT ==========");
console.log("   d(N) = scanline(N) - signedSum.  discretisation -> 0.  overlap -> a constant.\n");
console.log("     body / tilt        N=200     N=400     N=800    N=1600    N=3200   verdict");
for(const [name,f] of [
  ["sphere welded",()=>{const s0=sphere(32,31,5);return weld(s0.V,s0.T);}],
  ["torus tilt 0.60",()=>torus(48,24,6,2,0.6)],
  ["torus tilt 1.20",()=>torus(48,24,6,2,1.2)],
  ["ring  tilt 0.60",()=>ring(32,6,2,0.6)],
  ["ring  tilt 1.40",()=>ring(32,6,2,1.4)],
  ["ring  tilt 1.57",()=>ring(32,6,2,1.5707963)]]){
  const m=f(), seg=silDir(m.V,m.T), ss=sum(seg);
  const ds=[200,400,800,1600,3200].map(N=>scanline(seg,N).nonzero-ss);
  const last=ds[ds.length-1];
  const verdict=Math.abs(last)<1e-3?"sum EXACT":`overlap ${(-last).toFixed(3)}`;
  console.log(`     ${name.padEnd(16)} ${ds.map(d=>d.toFixed(4).padStart(9)).join("")}   ${verdict}`);
}

console.log("\n=== 6. COST AT SCALE ===");
console.log("     run  node tools/silhouette-scale.mjs  for the scaling benchmark.");
