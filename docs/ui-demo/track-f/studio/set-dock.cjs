// Use the same Appearance entry point as a user, then return to the overview.
module.exports=async function setDock(frame,mode='fixed'){
 const click=selector=>frame.locator(selector+':visible').first().click()
 if(!await frame.isVisible('.railControls')){
  await click('[data-a=moreTools]')
  await click('.toolsMenu [data-a=appearance]')
 }
 await click('[data-dock="'+mode+'"]')
 await click('[data-a=pathHome]')
}
