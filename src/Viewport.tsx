import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Box, Maximize, Minus, Plus, RotateCcw, Scan, Layers3, MousePointer2 } from 'lucide-react';
import { tileGeometry, type Settings, type Tile } from './geometry';
import { clipGeometry, type Connection } from './connections';

type Props={settings:Settings;tiles:Tile[];selected:string;onSelect:(id:string)=>void;color:string;connection:Connection};
export default function Viewport({settings,tiles,selected,onSelect,color,connection}:Props){
  const mount=useRef<HTMLDivElement>(null),api=useRef<{reset:()=>void;top:()=>void;zoom:(f:number)=>void}|null>(null);
  const cameraPose=useRef<{position:THREE.Vector3;target:THREE.Vector3;span:number}|null>(null);
  const [view,setView]=useState('3d'),[exploded,setExploded]=useState(false),[dimensions,setDimensions]=useState(true),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const host=mount.current;if(!host)return;
    let renderer:THREE.WebGLRenderer;
    try{renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});}catch{setFailed(true);return;}
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    renderer.setClearColor(0xf4f5f0,0);host.appendChild(renderer.domElement);
    const scene=new THREE.Scene();scene.up.set(0,0,1);
    const aspect=host.clientWidth/host.clientHeight;
    const camera=new THREE.PerspectiveCamera(36,aspect,1,10000);camera.up.set(0,0,1);
    const span=Math.max(settings.width,settings.length), target=new THREE.Vector3(settings.width/2,settings.length/2,10);
    const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.maxPolarAngle=Math.PI/2-0.04;controls.minDistance=100;controls.maxDistance=span*5;controls.target.copy(target);
    const reset=()=>{camera.position.set(target.x+span*1.03,target.y-span*1.12,span*1.24);controls.target.copy(target);controls.update();};
    const top=()=>{camera.position.set(target.x,target.y-0.1,span*1.9);controls.target.copy(target);controls.update();};
    api.current={reset,top,zoom:f=>{camera.position.sub(controls.target).multiplyScalar(f).add(controls.target);controls.update();}};
    if(cameraPose.current?.span===span){camera.position.copy(cameraPose.current.position);controls.target.copy(cameraPose.current.target);controls.update();}else if(view==='top')top();else reset();
    scene.add(new THREE.AmbientLight(0xffffff,2.0));
    const light=new THREE.DirectionalLight(0xfff7e8,3.2);light.position.set(-200,-300,900);light.castShadow=true;light.shadow.mapSize.set(2048,2048);light.shadow.camera.left=-900;light.shadow.camera.right=900;light.shadow.camera.top=900;light.shadow.camera.bottom=-900;light.shadow.normalBias=0.3;scene.add(light);
    const fill=new THREE.DirectionalLight(0xe2e9e9,1.3);fill.position.set(500,400,600);scene.add(fill);
    const plane=new THREE.Mesh(new THREE.PlaneGeometry(6000,6000),new THREE.ShadowMaterial({opacity:0.105}));plane.position.set(target.x,target.y,-0.6);plane.receiveShadow=true;scene.add(plane);
    const grid=new THREE.GridHelper(2400,96,0xc6cdc2,0xe0e4db);grid.rotation.x=Math.PI/2;grid.position.set(target.x,target.y,-0.4);(grid.material as THREE.Material).transparent=true;(grid.material as THREE.Material).opacity=0.5;scene.add(grid);
    const edgePoints=[new THREE.Vector3(0,0,0),new THREE.Vector3(settings.width,0,0),new THREE.Vector3(settings.width,settings.length,0),new THREE.Vector3(0,settings.length,0),new THREE.Vector3(0,0,0)];
    const border=new THREE.Line(new THREE.BufferGeometry().setFromPoints(edgePoints),new THREE.LineDashedMaterial({color:0x859381,dashSize:5,gapSize:4,transparent:true,opacity:0.6}));border.computeLineDistances();scene.add(border);
    const meshes:THREE.Mesh[]=[];
    tiles.forEach(tile=>{
      const geometry=tileGeometry(tile,settings);
      const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:tile.id===selected?'#e7b891':color,roughness:0.73,metalness:0}));
      mesh.position.set(tile.x+(exploded?(tile.column-(Math.max(...tiles.map(t=>t.column)))/2)*22:0),tile.y+(exploded?(tile.row-(Math.max(...tiles.map(t=>t.row)))/2)*22:0),0);
      mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.tileId=tile.id;scene.add(mesh);meshes.push(mesh);
      const edges=new THREE.LineSegments(new THREE.EdgesGeometry(geometry,30),new THREE.LineBasicMaterial({color:tile.id===selected?0x9e6a48:0x9eaa95,transparent:true,opacity:tile.id===selected?0.48:0.22}));edges.position.copy(mesh.position);scene.add(edges);
    });
    if(connection.type!=='none'&&!exploded){
      const clipmat=new THREE.MeshStandardMaterial({color:0x426b59,roughness:0.6});
      tiles.forEach(tile=>{
        const right=tiles.find(t=>t.row===tile.row&&t.column===tile.column+1),back=tiles.find(t=>t.column===tile.column&&t.row===tile.row+1);
        for(const [neighbor,vertical] of [[right,true],[back,false]] as const){if(!neighbor)continue;
          for(const fraction of [0.28,0.72]){
            const clip=new THREE.Mesh(clipGeometry(settings,connection),clipmat);clip.castShadow=true;
            const cavity=2*settings.wall+settings.gap+2*connection.tolerance,outer=cavity+2*connection.thickness;
            clip.scale.z=-1;
            if(vertical)clip.position.set(tile.x+tile.width+settings.gap/2-outer/2,tile.y+tile.length*fraction-connection.width/2,settings.height+connection.thickness);
            else {clip.rotation.z=Math.PI/2;clip.position.set(tile.x+tile.width*fraction+connection.width/2,tile.y+tile.length+settings.gap/2-outer/2,settings.height+connection.thickness);}
            scene.add(clip);
          }
        }
      });
    }
    const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();let down={x:0,y:0};
    const onDown=(e:PointerEvent)=>{down={x:e.clientX,y:e.clientY};};
    const click=(e:PointerEvent)=>{if(Math.hypot(e.clientX-down.x,e.clientY-down.y)>5)return;const rect=host.getBoundingClientRect();pointer.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);raycaster.setFromCamera(pointer,camera);const hit=raycaster.intersectObjects(meshes)[0];if(hit)onSelect(hit.object.userData.tileId);};
    renderer.domElement.addEventListener('pointerdown',onDown);renderer.domElement.addEventListener('pointerup',click);
    const resize=new ResizeObserver(()=>{const w=host.clientWidth,h=host.clientHeight;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();});resize.observe(host);
    let frame=0;const draw=()=>{frame=requestAnimationFrame(draw);controls.update();renderer.render(scene,camera);};draw();
    return()=>{cameraPose.current={position:camera.position.clone(),target:controls.target.clone(),span};cancelAnimationFrame(frame);resize.disconnect();controls.dispose();scene.traverse(o=>{const m=o as THREE.Mesh;if(m.geometry)m.geometry.dispose();if(m.material)(Array.isArray(m.material)?m.material:[m.material]).forEach(x=>x.dispose());});renderer.dispose();renderer.domElement.remove();};
  },[settings,tiles,selected,color,exploded,connection]);
  return <div className="viewport">
    <div className="canvas-toolbar"><div className="segmented"><button className={view==='3d'?'active':''} onClick={()=>{setView('3d');api.current?.reset();}}><Box size={14}/>3D view</button><button className={view==='top'?'active':''} onClick={()=>{setView('top');api.current?.top();}}><Scan size={14}/>Top view</button></div><div className="canvas-options"><button className={exploded?'on':''} onClick={()=>setExploded(!exploded)} title="Separate modules in the preview"><Layers3 size={15}/><span>Explode</span></button><button className={dimensions?'on':''} onClick={()=>setDimensions(!dimensions)} title="Toggle dimensions"><span className="measure-icon">↔</span></button></div></div>
    <div ref={mount} className="three-mount" aria-label="Interactive 3D drawer organizer preview"/>
    {failed&&<div className="webgl-error">3D preview needs WebGL. Your configuration and STL exports still work.</div>}
    <div className="canvas-label"><span className="live-dot"/>LIVE PREVIEW <span className="canvas-label-divider">/</span> {tiles.length} individual modules</div>
    {dimensions&&<><div className="dimension width-dimension">←<span>{settings.width} mm</span>→</div><div className="dimension length-dimension">←<span>{settings.length} mm</span>→</div></>}
    <div className="axis"><span className="z">Z</span><span className="y">Y</span><span className="x">X</span><svg width="55" height="55"><path d="M26 32V8M26 32L7 43M26 32L48 43" fill="none" stroke="#a1ab9d" strokeWidth="1.5"/></svg></div>
    <div className="zoom-controls"><button title="Zoom in" onClick={()=>api.current?.zoom(0.85)}><Plus size={17}/></button><button title="Zoom out" onClick={()=>api.current?.zoom(1.15)}><Minus size={17}/></button><div/><button title="Reset camera" onClick={()=>{setView('3d');api.current?.reset();}}><Maximize size={16}/></button></div>
    <div className="canvas-hint"><MousePointer2 size={12}/><span>Drag to orbit</span><i/>Scroll to zoom<i/>Click a module to edit</div>
  </div>;
}
