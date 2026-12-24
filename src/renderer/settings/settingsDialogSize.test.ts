import {expect,it} from 'vitest'
import {settingsDialogSize} from './settingsDialogSize'
it.each([
 [1400,1000,980,760],
 [900,700,828,595],
 [760,540,720,508],
 [720,520,688,488],
 [640,480,608,448],
 [1400,500,980,468],
 [500,1000,468,760],
 [20,20,0,0],
])('phase17 T-U-001 caps the %s × %s window independently to %s × %s',(width,height,w,h)=>{
 expect(settingsDialogSize(width,height)).toStrictEqual({width:w,height:h})
})
