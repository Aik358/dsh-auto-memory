// Frozen public F sample. Never import the host configuration here.
module.exports = {
  "defaults": {
    "associativeMemoryEnabled": true,
    "memoryAnchorEnabled": false,
    "jsDecideCooldownRounds": 1,
    "jsDecideDeltaExp": 0.01,
    "jsDecideExcerptChars": 40,
    "activationEmitMode": "canary-explicit",
    "activationInboxEnabled": true,
    "activationDeliveryCooldownMinutes": null,
    "shadowRetrievalEnabled": true,
    "contextBridgeEnabled": true,
    "l0IndexEnabled": true,
    "jsDecideCandidateScheme": "balanced",
    "jsDecideCandidatesN": 4,
    "semanticEngineMode": "auto",
    "semanticEmbedIncremental": true,
    "reasoningObserverEnabled": true,
    "promptSectionToggles": {},
    "injectEnabled": true,
    "injectBudgetChars": 8000,
    "tier0CatalogEnabled": true,
    "tier0MaxTokens": 600,
    "rulesLayeringMode": "self",
    "recentDaysInjected": 1,
    "externalInjectionChars": 1400,
    "snapshotMinGapRounds": 40,
    "fullInjectWaterPct": "25",
    "fullInjectSemanticChars": 800,
    "slimEveryRounds": 15,
    "snapshotReinjectOnCompact": true,
    "tier0BudgetShare": 0.25,
    "snapshotTieredInject": true,
    "waterLevelThresholdMode": "auto",
    "officialCompactionRatio": null,
    "officialHeadroomTokens": null,
    "waterLevelAutoMargin": 0.9,
    "promptLayers": "",
    "contextBridgeObserveChildSessions": true,
    "episodicRetention": 256,
    "factRetentionMax": 1000,
    "noteCapacityChars": 24000,
    "userCapacityChars": 24000,
    "autoConsolidateMinChars": 240,
    "autoConsolidate": true,
    "autoConsolidateCooldownMinutes": 30,
    "autoConsolidateDailyMax": 8,
    "memoryFileIndexEnabled": false,
    "memoryHubEnabled": true,
    "episodicMinSegments": 2,
    "procedureMinSessions": 3,
    "procedureMinSuccess": 2,
    "procedureCorrectionCap": 0.3,
    "procedureHighRiskApproval": true,
    "procedureInjectEnabled": true,
    "procedureActiveLevel": "checklist",
    "handoffEnabled": true,
    "autoContinueEnabled": false,
    "handoffPlanChars": 1200,
    "criteriaGate": true,
    "handoffLedgerChars": 800,
    "waterLevelWindowTokens": 0,
    "waterLevelThreshold": 0.75,
    "waterLevelAdvisory": true,
    "waterLevelAutoHandoff": true,
    "waterLevelProxyCompat": true,
    "autoPopupEnabled": true,
    "unattendedMode": false,
    "unattendedAuto": false,
    "autoContinueConfirmSeconds": 35,
    "autoContinueCooldownMinutes": 30,
    "autoArchiveCheckMin": 60,
    "workbenchLoopShort": 10,
    "workbenchLoopLong": 24,
    "workbenchRetryMs": 30000,
    "awayMinutes": 60,
    "autoSummaryTimes": [],
    "consolidateScheduleEnabled": true,
    "consolidateScheduleTime": "09:30",
    "consolidateScheduleDays": 7,
    "maintainScheduleEnabled": true,
    "maintainScheduleTime": "10:00",
    "userMemoryDir": "/demo/preferences",
    "projectMemoryDir": ".dsh-memory",
    "dayBoundaryMinutes": 450,
    "reflectEnabled": true,
    "reflectStyle": "auto",
    "workspaceDiscoverMax": 200,
    "globalBriefEnabled": true,
    "globalBriefWatchMemory": true,
    "globalBriefWatchDocs": true,
    "globalBriefWatchExternal": true,
    "globalBriefWatchTeam": true,
    "globalBriefChars": 1200,
    "globalBriefInstruction": "soft",
    "globalBriefUnattended": true,
    "locale": "zh",
    "teamEnabled": false,
    "teamServerUrl": "",
    "teamId": "",
    "teamProjectId": "",
    "teamMemberName": "",
    "teamInjectEnabled": false,
    "teamConflictPolicy": "ask",
    "teamAuditEnabled": false,
    "teamShowMemberBadges": true,
    "teamSyncTransport": "s3",
    "teamEndpoint": "",
    "teamBucket": "",
    "teamRegion": "",
    "teamAccessKeyId": "",
    "teamSecretAccessKey": "",
    "teamPathStyle": true,
    "teamSyncIntervalMs": 5000,
    "teamOutboxMaxItems": 500,
    "teamPullPageLimit": 200,
    "teamPushPath": "",
    "teamMaxConflicts": 200,
    "teamE2E": "off",
    "teamUsageReport": false,
    "teamUsageLog": "",
    "teamDerivedDebounceMs": 2000,
    "injectExcludeSources": []
  },
  "policy": {
    "scenarios": {
      "human_full": {
        "rules": true,
        "plan": true,
        "handoff": true,
        "events": true,
        "portrait": true,
        "semantic": true,
        "calendar": true,
        "externalMemory": true,
        "workspaceMap": true,
        "recentLogs": true,
        "reflection": true,
        "diagnostics": false
      },
      "human_slim": {
        "rules": true,
        "plan": true,
        "handoff": true,
        "events": true,
        "portrait": true,
        "semantic": true,
        "calendar": true,
        "externalMemory": false,
        "workspaceMap": true,
        "recentLogs": false,
        "reflection": false,
        "diagnostics": false
      },
      "run_full": {
        "rules": true,
        "plan": true,
        "handoff": true,
        "events": true,
        "portrait": false,
        "semantic": true,
        "calendar": true,
        "externalMemory": false,
        "workspaceMap": true,
        "recentLogs": false,
        "reflection": false,
        "diagnostics": false
      },
      "run_slim": {
        "rules": true,
        "plan": false,
        "handoff": false,
        "events": true,
        "portrait": false,
        "semantic": false,
        "calendar": false,
        "externalMemory": false,
        "workspaceMap": false,
        "recentLogs": false,
        "reflection": false,
        "diagnostics": false
      }
    },
    "links": {
      "rules": "rules-section",
      "plan": "whiteboard-plan",
      "handoff": "handoff-ledger",
      "calendar": "calendar",
      "externalMemory": "external-memory",
      "workspaceMap": "workspace-map"
    },
    "needsHandoff": [
      "plan",
      "handoff"
    ]
  }
}

// Injected only into an offline preview or a test. No host persistence or network.
function makePreferenceFixture({defaults,policy}) {
  const sessions=new Map()
  const clone=v=>JSON.parse(JSON.stringify(v))
  function state(scope) {
    if (!sessions.has(scope.identity)) {
      const values=clone(defaults)
      for (const [name,modules] of Object.entries(policy.scenarios)) {
        for (const [id,on] of Object.entries(modules)) if (!policy.links[id]) values['module:'+name+':'+id]=on
      }
      sessions.set(scope.identity,{defaults,values,policy,revision:0,simulated:true,version:'Auto Memory · F V1.2 本地预览'})
    }
    return sessions.get(scope.identity)
  }
  return {
    preferenceAccess:{developer:true,team:true,skills:true},
    readPreferences(scope) {return clone(state(scope))},
    savePreferences(scope,{revision,patch}) {
      const current=state(scope)
      if (revision!==current.revision || Object.keys(patch).some(k=>!Object.hasOwn(current.values,k) ||
          ['teamAccessKeyId','teamSecretAccessKey'].includes(k))) return {ok:false}
      const minutes=current.values.activationDeliveryCooldownMinutes
      if (minutes) current.lastCooldown=minutes
      Object.assign(current.values,clone(patch))
      current.revision++
      return clone({ok:true,revision:current.revision,values:current.values,lastCooldown:current.lastCooldown})
    }
  }
}
module.exports.makePreferenceFixture=makePreferenceFixture

module.exports.addPreferences=function(source) {
  const anchor='createIter5Services(iter5HostReads())'
  if (source.split(anchor).length!==2) throw Error('Expected a single F provider')
  const {defaults,policy}=module.exports
  return source.replace(anchor,()=> 'createIter5Services(Object.assign(iter5HostReads(),('+
    makePreferenceFixture.toString()+')('+JSON.stringify({defaults,policy})+')))')
}
