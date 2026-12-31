import type { TabState } from "./tab-state";
import { frameOf, onElement, toViewport } from "./elements";

/** Runs in the page: where a click on this control really lands, or why it cannot. */
const FIND_CLICK_POINT = `el=>{
      const flatParent=(node)=>{
        if(node.assignedSlot) return node.assignedSlot;
        if(node.parentElement) return node.parentElement;
        const root=node.getRootNode();
        return root instanceof ShadowRoot ? root.host : null;
      };
      const composedContains=(container,candidate)=>{
        for(let cur=candidate;cur;cur=flatParent(cur)){
          if(cur===container) return true;
        }
        return false;
      };
      const nodeHasTextRectAtPoint=(candidate,x,y)=>{
        if(candidate.nodeType===Node.TEXT_NODE){
          if(!candidate.textContent) return false;
          const range=document.createRange();
          range.selectNodeContents(candidate);
          for(const r of Array.from(range.getClientRects())){
            if(x>=r.left-2&&x<=r.right+2&&y>=r.top-2&&y<=r.bottom+2) return true;
          }
          return false;
        }
        if(candidate instanceof Element && getComputedStyle(candidate).display==="contents"){
          return Array.from(candidate.childNodes).some((child)=>nodeHasTextRectAtPoint(child,x,y));
        }
        return false;
      };
      const resolveSlottedTextHostInShadow=(shadow,host,x,y)=>{
        const candidates=[];
        for(const slot of Array.from(shadow.querySelectorAll("slot"))){
          const assigned=slot.assignedNodes({flatten:true});
          if(assigned.some((assignedNode)=>nodeHasTextRectAtPoint(assignedNode,x,y))){
            const targetEl=slot.parentElement ?? slot;
            if(
              targetEl!==host &&
              getComputedStyle(slot).pointerEvents!=="none" &&
              getComputedStyle(targetEl).pointerEvents!=="none" &&
              !candidates.includes(targetEl)
            ){
              candidates.push(targetEl);
            }
          }
        }
        if(candidates.length===0) return null;
        if(candidates.length===1) return candidates[0];
        if(typeof shadow.elementsFromPoint==="function"){
          const stack=shadow.elementsFromPoint(x,y);
          for(const item of stack){
            if(item.getRootNode()!==shadow) continue;
            for(const candidate of candidates){
              if(item===candidate || candidate.contains(item)) return candidate;
            }
          }
        }
        return candidates[0];
      };
      const resolveSlottedElementInShadow=(shadow,hit)=>{
        if(!hit || hit.getRootNode()===shadow) return null;
        for(const slot of Array.from(shadow.querySelectorAll("slot"))){
          for(const assigned of slot.assignedElements({flatten:true})){
            if(assigned===hit || composedContains(assigned,hit)){
              return slot.parentElement ?? slot;
            }
          }
        }
        return null;
      };
      const checkPoint=(target,x,y)=>{
        let deepestHit=null;
        for(let node=target;node;node=node.getRootNode().host){
          const root=node.getRootNode();
          let hit=root.elementFromPoint(x,y);
          if(root instanceof ShadowRoot){
            // Chromium retargets hits on light-DOM text nodes assigned to a <slot>
            // to the shadow host (or an outer ancestor) instead of the shadow element
            // wrapping the slot. Resolve to the slot's shadow owner only when an
            // assigned text node actually spans the hit point.
            if(!hit || hit===root.host || composedContains(hit,root.host)){
              const resolved=resolveSlottedTextHostInShadow(root,root.host,x,y);
              if(resolved) hit=resolved;
            } else if(!composedContains(node,hit)){
              const resolved=resolveSlottedElementInShadow(root,hit);
              if(resolved) hit=resolved;
            }
          }
          if(!deepestHit) deepestHit=hit;
          if(!hit || !composedContains(node,hit)) return {error:"covered",hit};
        }
        return {hit:deepestHit};
      };
      const pointFor=(target,avoidLinks=false)=>{
        target.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
        const r=target.getBoundingClientRect();
        if(!r.width||!r.height) return {error:"unavailable"};
        const left=Math.max(0,r.left), right=Math.min(innerWidth,r.right);
        const top=Math.max(0,r.top), bottom=Math.min(innerHeight,r.bottom);
        if(left>=right||top>=bottom) return {error:"unavailable"};
        const cx=(left+right)/2, cy=(top+bottom)/2;
        let x=cx, y=cy;
        let checked=checkPoint(target,x,y);
        if(avoidLinks && !("error" in checked) && !target.closest('a[href]') && checked.hit?.closest?.('a[href]')){
          const inset=Math.min(10,(right-left)/4);
          for(const px of [left+inset,right-inset]){
            const alt=checkPoint(target,px,cy);
            if(!("error" in alt) && !alt.hit?.closest?.('a[href]')){
              x=px;
              checked=alt;
              break;
            }
          }
        }
        if("error" in checked) return checked;
        const a=target.closest('a[href]');
        const blankLink=a?.target.toLowerCase()==='_blank' && !a.hasAttribute('download') &&
          (a.protocol==='https:' || a.protocol==='http:');
        // A plain non-submit button may itself declare a new window.
        // Read only that declaration, never evaluate or copy page script.
        const button=target.closest("button[onclick]");
        const popup=button?.type==="button" &&
          button.getAttribute("onclick").trimStart().startsWith("window.open(");
        return {x,y,opensTab:blankLink||popup};
      };
      if(el.matches(':disabled,[aria-disabled=true]')) throw Error("Control is unavailable.");
      const comboboxTrigger=()=>{
        if(!(el instanceof HTMLInputElement)||!el.matches("[role='combobox'],[aria-autocomplete='list'],[aria-autocomplete='both']")) return null;
        return el.parentElement?.closest("[role='combobox'],[aria-haspopup='listbox'],button,[role='button'],[class*='__control'],[class*='-control'],.select-shell") ?? null;
      };
      const ancestorsVisible=(node)=>{
        for(let cur=flatParent(node);cur;cur=flatParent(cur)){
          const s=getComputedStyle(cur);
          if(s.display==="none"||s.visibility==="hidden"||s.visibility==="collapse"||s.opacity==="0") return false;
        }
        return true;
      };
      const isVisibleFallback=(candidate)=>{
        if(!candidate || candidate.matches(':disabled,[aria-disabled=true]')) return false;
        const s=getComputedStyle(candidate);
        if(
          s.display==="none" ||
          s.visibility==="hidden" ||
          s.visibility==="collapse" ||
          s.opacity==="0" ||
          s.pointerEvents==="none" ||
          !ancestorsVisible(candidate)
        ) return false;
        const cr=candidate.getBoundingClientRect();
        return cr.width>=2 && cr.height>=2;
      };
      const toggleTargets=()=>{
        if(!(el instanceof HTMLInputElement) || (el.type!=="checkbox" && el.type!=="radio")) return [];
        const candidates=[];
        const add=(candidate)=>{
          if(candidate && candidate!==el && !candidates.includes(candidate) && isVisibleFallback(candidate)){
            candidates.push(candidate);
          }
        };
        for(const label of Array.from(el.labels ?? [])) add(label);
        add(el.closest("label"));
        add(el.parentElement?.closest("[role='checkbox'],[role='radio'],[role='switch']"));
        const root=el.getRootNode();
        if(root instanceof ShadowRoot){
          const host=root.host;
          add(host.closest("label"));
          const hostRoot=host.getRootNode();
          if(host.id && (hostRoot instanceof Document || hostRoot instanceof ShadowRoot)){
            try{
              for(const label of Array.from(hostRoot.querySelectorAll('label[for="'+CSS.escape(host.id)+'"]'))){
                add(label);
              }
            }catch{}
          }
          add(host.matches("[role='checkbox'],[role='radio'],[role='switch']") ? host : host.closest("[role='checkbox'],[role='radio'],[role='switch']"));
          if(root.querySelectorAll("input:not([type='hidden']),select,textarea,button").length===1){
            add(host);
          }
        }
        return candidates;
      };
      const style=getComputedStyle(el);
      const rect=el.getBoundingClientRect();
      const isToggleInput=el instanceof HTMLInputElement && (el.type==="checkbox" || el.type==="radio");
      const dummy=style.opacity==="0"||rect.width<2||rect.height<2;
      const direct=dummy?{error:"unavailable"}:pointFor(el);
      if(!("error" in direct)) return direct;
      const trigger=comboboxTrigger();
      if(trigger&&(dummy||direct.error==="unavailable"||(direct.hit&&(direct.hit===trigger||composedContains(trigger,direct.hit))))){
        const fallback=pointFor(trigger);
        if(!("error" in fallback)) return fallback;
        throw Error(fallback.error==="covered"?"Control is covered.":"Control is unavailable.");
      }
      if(isToggleInput){
        const candidates=toggleTargets();
        let covered=direct.error==="covered";
        if(
          dummy &&
          candidates.length>0 &&
          style.display!=="none" &&
          style.visibility!=="hidden" &&
          style.visibility!=="collapse" &&
          style.pointerEvents!=="none" &&
          rect.width>=2 &&
          rect.height>=2 &&
          ancestorsVisible(el)
        ){
          const transparentDirect=pointFor(el);
          if(!("error" in transparentDirect)) return transparentDirect;
          if(transparentDirect.error==="covered") covered=true;
        }
        for(const candidate of candidates){
          if(!dummy && direct.error==="covered" && (!direct.hit || !composedContains(candidate,direct.hit))){
            continue;
          }
          const fallback=pointFor(candidate,true);
          if(!("error" in fallback)) return fallback;
          if(fallback.error==="covered") covered=true;
        }
        if(covered) throw Error("Control is covered.");
      }
      throw Error(direct.error==="covered"?"Control is covered.":"Control is unavailable.");
    }`;

export async function pointOf(tab: TabState, ref: string) {
  const position = await onElement<{
    x: number;
    y: number;
    opensTab?: boolean;
  }>(tab, ref, FIND_CLICK_POINT);
  const point = await toViewport(tab, frameOf(tab, ref), position);
  return { ...point, opensTab: !!position.opensTab };
}
