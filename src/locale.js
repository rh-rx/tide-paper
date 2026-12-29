import classic from './classic.en.json'
import React from 'react'
import coach from './coach.en.json'
import radar from './radar.en.json'
import lab from './lab.en.json'
import UI from './studio.en.json'
const words={...classic,...coach,...radar,...lab,...UI}
const simple=new Map(Object.entries(words))
const partial=new RegExp(Object.keys(words).filter(k=>/^[\u3400-\u9fff]{2,}$/.test(k)).sort((a,b)=>b.length-a.length).join('|'),'g')
const han=/[\u3400-\u9fff]/
let english=false
export function setLanguage(value){
 english=value==='en'
 document.title=english?'Tide 2.0 · Paper trading studio':'Tide 2.0 · 模拟交易与训练'
}
export function translate(t){
 if(typeof t!=='string'||!english||!han.test(t))return t
 const s=t.trim(),match=simple.get(s)
 if(match)return t.replace(s,match)
 const result=t.replace(partial,part=>' '+simple.get(part)+' ').replace(/ +/g,' ').trim()
 return result
}
// Translate at the presentation boundary. Keep form values, order keys and persisted data intact.
const render=React.createElement
React.createElement=function(type,props,...children){
 if(english&&(typeof type==='string'||type===React.Fragment)){
  if(props&&['title','placeholder','aria-label','alt'].some(k=>typeof props[k]==='string')){
    props={...props}
    for(const key of ['title','placeholder','aria-label','alt'])if(typeof props[key]==='string')props[key]=translate(props[key])
  }
  if(type!=='textarea'&&props?.translate!=='no'){
    for(let i=0;i<children.length;i++)if(typeof children[i]==='string')children[i]=translate(children[i])
  }
 }
 return render(type,props,...children)
}
