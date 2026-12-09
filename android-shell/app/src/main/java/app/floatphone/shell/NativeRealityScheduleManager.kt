package app.floatphone.shell
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/** Durable local scheduler for deterministic Reality Bridge rules. */
object NativeRealityScheduleManager {
 private const val PREFS="native_reality_schedules"
 private const val KEY_RULES="rules"
 fun configure(context:Context,rules:JSONArray) {
  val app=context.applicationContext
  val old=JSONArray(app.getSharedPreferences(PREFS,Context.MODE_PRIVATE).getString(KEY_RULES,"[]")?:"[]")
  val ids=HashSet<String>()
  for(i in 0 until rules.length()) {
   val rule=rules.optJSONObject(i)?:continue
   val schedule=rule.optJSONObject("schedule")?:continue
   val id=rule.optString("id").trim()
   if(id.isEmpty()) continue
   ids.add(id)
   if(rule.optBoolean("enabled",false)) scheduleNext(app,id,schedule,System.currentTimeMillis()) else cancel(app,id)
  }
  for(i in 0 until old.length()) {
   val id=old.optJSONObject(i)?.optString("id").orEmpty()
   if(id.isNotBlank() && id !in ids) cancel(app,id)
  }
  val saved=JSONArray()
  for(i in 0 until rules.length()) {
   val rule=rules.optJSONObject(i)?:continue
   if(rule.optJSONObject("schedule")!=null && rule.optString("id").isNotBlank())
    saved.put(JSONObject().put("id",rule.optString("id")).put("enabled",rule.optBoolean("enabled",false)).put("schedule",rule.optJSONObject("schedule")))
  }
  app.getSharedPreferences(PREFS,Context.MODE_PRIVATE).edit().putString(KEY_RULES,saved.toString()).commit()
 }
 fun restore(context:Context) {
  val rules=JSONArray(context.applicationContext.getSharedPreferences(PREFS,Context.MODE_PRIVATE).getString(KEY_RULES,"[]")?:"[]")
  val now=System.currentTimeMillis()
  for(i in 0 until rules.length()) {
   val item=rules.optJSONObject(i)?:continue
   if(item.optBoolean("enabled",false)) scheduleNext(context,item.optString("id"),item.optJSONObject("schedule")?:continue,now)
  }
 }
 fun onAlarm(context:Context,ruleId:String) {
  val rules=JSONArray(context.applicationContext.getSharedPreferences(PREFS,Context.MODE_PRIVATE).getString(KEY_RULES,"[]")?:"[]")
  val item=(0 until rules.length()).mapNotNull{rules.optJSONObject(it)}.firstOrNull{it.optString("id")==ruleId && it.optBoolean("enabled",false)}?:return
  scheduleNext(context,ruleId,item.optJSONObject("schedule")?:return,System.currentTimeMillis())
  NativeRealityBridge.capture(context,"__native_schedule__",ruleId,"schedule:"+ruleId+":"+System.currentTimeMillis())
 }
 private fun scheduleNext(context:Context,id:String,s:JSONObject,now:Long) {
  val due=when(s.optString("kind")) {
   "interval" -> now+s.optLong("minutes",60L).coerceIn(1L,525600L)*60000L
   "daily" -> nextClock(now,s.optString("time","08:00"),null)
   "weekly" -> nextClock(now,s.optString("time","08:00"),s.optInt("weekday",0).coerceIn(0,6))
   else -> 0L
  }
  if(due<=now)return
  val intent=Intent(context,NativeRealityScheduleReceiver::class.java).setAction(NativeRealityScheduleReceiver.ACTION_SCHEDULE_DUE).putExtra(NativeRealityScheduleReceiver.EXTRA_RULE_ID,id)
  val pending=PendingIntent.getBroadcast(context,id.hashCode(),intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,due,pending)
 }
 private fun nextClock(now:Long,value:String,weekday:Int?):Long {
  val p=value.split(":"); val h=p.getOrNull(0)?.toIntOrNull()?.coerceIn(0,23)?:8; val m=p.getOrNull(1)?.toIntOrNull()?.coerceIn(0,59)?:0
  val c=Calendar.getInstance().apply{timeInMillis=now;set(Calendar.HOUR_OF_DAY,h);set(Calendar.MINUTE,m);set(Calendar.SECOND,0);set(Calendar.MILLISECOND,0)}
  if(weekday==null){if(c.timeInMillis<=now)c.add(Calendar.DAY_OF_YEAR,1)}else{
   val target=if(weekday==0)Calendar.SUNDAY else Calendar.SUNDAY+weekday
   var delta=(target-c.get(Calendar.DAY_OF_WEEK)+7)%7
   if(delta==0 && c.timeInMillis<=now)delta=7
   c.add(Calendar.DAY_OF_YEAR,delta)
  }
  return c.timeInMillis
 }
 private fun cancel(context:Context,id:String){
  val intent=Intent(context,NativeRealityScheduleReceiver::class.java).setAction(NativeRealityScheduleReceiver.ACTION_SCHEDULE_DUE).putExtra(NativeRealityScheduleReceiver.EXTRA_RULE_ID,id)
  val p=PendingIntent.getBroadcast(context,id.hashCode(),intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(p);p.cancel()
 }
}