package com.horusmaps.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Payment
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

private const val HORUS_DEVELOPER_API = "https://horus-maps-final.horus-egypt-company.workers.dev"

private data class DeveloperProject(
    val id: String,
    val name: String,
    val domain: String,
    val createdAt: String
)

private data class DeveloperKey(
    val id: String,
    val projectId: String,
    val name: String,
    val prefix: String,
    val createdAt: String,
    val lastUsedAt: String?
)

private data class DeveloperPlan(
    val id: String,
    val name: String,
    val price: String,
    val requestLimit: Int,
    val projectLimit: Int,
    val apiKeyLimit: Int,
    val description: String
)

private val FALLBACK_DEVELOPER_PLANS = listOf(
    DeveloperPlan("free", "FREE", "\$0 / month", 10000, 1, 3, "للتجربة والتطوير الأولي، مع إمكانية اختبار واجهات Horus."),
    DeveloperPlan("starter", "STARTER", "\$15 / month", 50000, 2, 10, "للمطورين المستقلين والمشاريع الصغيرة."),
    DeveloperPlan("plus", "PLUS", "\$35 / month", 100000, 3, 20, "للتطبيقات الناشئة والاستخدام التجاري المحدود."),
    DeveloperPlan("pro", "PRO", "\$99 / month", 500000, 10, 100, "للمنتجات النامية والتكاملات متعددة الخدمات."),
    DeveloperPlan("business", "BUSINESS", "\$249 / month", 2000000, 25, 500, "للشركات والمنتجات ذات حركة الاستخدام المرتفعة."),
    DeveloperPlan("enterprise", "ENTERPRISE", "Custom pricing", 10000000, 100, 2000, "حلول مؤسسية مخصصة مع حدود واتفاقية خدمة حسب العقد.")
)

private data class DeveloperResponse(
    val status: Int,
    val body: JSONObject
)

private suspend fun safeDeveloperRequest(
    action: suspend () -> DeveloperResponse
): DeveloperResponse = try {
    action()
} catch (_: Exception) {
    DeveloperResponse(0, JSONObject().put("error", "تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى."))
}

private object HorusDeveloperApi {
    private suspend fun request(
        path: String,
        token: String,
        method: String = "GET",
        body: JSONObject? = null
    ): DeveloperResponse = withContext(Dispatchers.IO) {
        val connection = (URL(HORUS_DEVELOPER_API + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 12000
            readTimeout = 20000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) connection.outputStream.use {
                it.write(body.toString().toByteArray(Charsets.UTF_8))
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            DeveloperResponse(status, runCatching { JSONObject(text) }.getOrElse {
                JSONObject().put("error", "استجابة غير مفهومة من الخادم.")
            })
        } finally {
            connection.disconnect()
        }
    }

    suspend fun overview(token: String) = request("/v1/developer/overview", token)
    suspend fun projects(token: String) = request("/v1/developer/projects", token)
    suspend fun plans(token: String) = request("/v1/developer/plans", token)
    suspend fun usage(token: String) = request("/v1/developer/usage", token)
    suspend fun keys(token: String) = request("/v1/developer/keys", token)

    suspend fun createProject(token: String, name: String, domain: String) =
        request("/v1/developer/projects", token, "POST",
            JSONObject().put("name", name).put("domain", domain))

    suspend fun createKey(token: String, projectId: String, name: String) =
        request("/v1/developer/keys", token, "POST",
            JSONObject().put("projectId", projectId).put("name", name))

    suspend fun revokeKey(token: String, keyId: String) =
        request("/v1/developer/keys/revoke", token, "POST",
            JSONObject().put("keyId", keyId))

    suspend fun requestUpgrade(token: String, planId: String) =
        request("/v1/developer/subscribe", token, "POST",
            JSONObject().put("planId", planId))
}

@Composable
fun DeveloperPortalScreen(
    sessionToken: String,
    accountEmail: String,
    onBack: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var selectedTab by remember { mutableStateOf("overview") }
    var loading by remember { mutableStateOf(true) }
    var working by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var infoMessage by remember { mutableStateOf<String?>(null) }
    var planName by remember { mutableStateOf("FREE") }
    var planLimit by remember { mutableStateOf(10000) }
    var projectLimit by remember { mutableStateOf(1) }
    var requestCount by remember { mutableStateOf(0) }
    var projects by remember { mutableStateOf(emptyList<DeveloperProject>()) }
    var keys by remember { mutableStateOf(emptyList<DeveloperKey>()) }
    var plans by remember { mutableStateOf(emptyList<DeveloperPlan>()) }
    var showProjectDialog by remember { mutableStateOf(false) }
    var projectName by remember { mutableStateOf("") }
    var projectDomain by remember { mutableStateOf("") }
    var newlyCreatedKey by remember { mutableStateOf<String?>(null) }

    fun refresh() {
        scope.launch {
            loading = true
            errorMessage = null
            val overviewResult = safeDeveloperRequest { HorusDeveloperApi.overview(sessionToken) }
            val projectsResult = safeDeveloperRequest { HorusDeveloperApi.projects(sessionToken) }
            val keysResult = safeDeveloperRequest { HorusDeveloperApi.keys(sessionToken) }
            val plansResult = safeDeveloperRequest { HorusDeveloperApi.plans(sessionToken) }
            val usageResult = safeDeveloperRequest { HorusDeveloperApi.usage(sessionToken) }

            if (overviewResult.status in 200..299 && overviewResult.body.optBoolean("ok")) {
                val overview = overviewResult.body
                planName = overview.optString("planName", "FREE")
                planLimit = overview.optInt("requestLimit", 10000)
                projectLimit = overview.optInt("projectLimit", 1)
                requestCount = overview.optInt("requestsUsed", 0)
            } else {
                errorMessage = overviewResult.body.optString(
                    "error",
                    "خدمات منصة المطورين غير مفعّلة على الخادم حتى الآن."
                )
            }

            if (projectsResult.status in 200..299 && projectsResult.body.optBoolean("ok")) {
                val array = projectsResult.body.optJSONArray("projects") ?: JSONArray()
                projects = (0 until array.length()).mapNotNull { i ->
                    array.optJSONObject(i)?.let {
                        DeveloperProject(
                            it.optString("projectId"),
                            it.optString("name"),
                            it.optString("domain"),
                            it.optString("createdAt")
                        )
                    }
                }
            }
            if (keysResult.status in 200..299 && keysResult.body.optBoolean("ok")) {
                val array = keysResult.body.optJSONArray("keys") ?: JSONArray()
                keys = (0 until array.length()).mapNotNull { i ->
                    array.optJSONObject(i)?.let {
                        DeveloperKey(
                            it.optString("keyId"),
                            it.optString("projectId"),
                            it.optString("name"),
                            it.optString("prefix"),
                            it.optString("createdAt"),
                            it.optString("lastUsedAt").takeIf(String::isNotBlank)
                        )
                    }
                }
            }
            if (plansResult.status in 200..299 && plansResult.body.optBoolean("ok")) {
                val array = plansResult.body.optJSONArray("plans") ?: JSONArray()
                val remotePlans = (0 until array.length()).mapNotNull { i ->
                    array.optJSONObject(i)?.let {
                        DeveloperPlan(
                            it.optString("planId"),
                            it.optString("name"),
                            it.optString("price"),
                            it.optInt("requestLimit"),
                            it.optInt("projectLimit"),
                            it.optInt("apiKeyLimit"),
                            it.optString("description")
                        )
                    }
                }
                // Keep the complete catalog visible while an older Worker version is being deployed.
                plans = if (remotePlans.map { it.id }.toSet().containsAll(FALLBACK_DEVELOPER_PLANS.map { it.id })) {
                    remotePlans
                } else {
                    FALLBACK_DEVELOPER_PLANS
                }
            }
            if (usageResult.status in 200..299 && usageResult.body.optBoolean("ok")) {
                requestCount = usageResult.body.optInt("requestsUsed", requestCount)
            }
            loading = false
        }
    }

    LaunchedEffect(sessionToken) { refresh() }

    Column(
        Modifier.fillMaxSize().background(Color(0xFFF4F7FB))
    ) {
        Row(
            Modifier.fillMaxWidth().background(Color.White).padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.Default.ArrowBack, contentDescription = "رجوع", tint = Color(0xFF26364A))
            }
            Column(Modifier.weight(1f)) {
                Text("HORUS DEVELOPER", color = Color(0xFF087FE5), fontSize = 10.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = 1.4.sp)
                Text("منصة المطورين", color = Color(0xFF172B45), fontSize = 20.sp, fontWeight = FontWeight.Bold)
                Text(accountEmail, color = Color(0xFF8290A2), fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            IconButton(onClick = { refresh() }, enabled = !loading) {
                Icon(Icons.Default.Refresh, contentDescription = "تحديث", tint = Color(0xFF087FE5))
            }
        }

        Row(
            Modifier.fillMaxWidth().background(Color.White).padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            listOf(
                "overview" to "الرئيسية",
                "apis" to "APIs",
                "projects" to "المشاريع",
                "keys" to "المفاتيح",
                "plans" to "الاشتراكات"
            ).forEach { (id, label) ->
                Surface(
                    modifier = Modifier.weight(1f).clickable { selectedTab = id },
                    shape = RoundedCornerShape(12.dp),
                    color = if (selectedTab == id) Color(0xFFE5F1FF) else Color(0xFFF4F6F9)
                ) {
                    Box(Modifier.padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                        Text(label, color = if (selectedTab == id) Color(0xFF087FE5) else Color(0xFF64748B), fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }

        if (loading) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = Color(0xFF087FE5))
            }
        } else {
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (errorMessage != null) {
                    PortalCard {
                        Text("تعذر الاتصال بمنصة المطورين", color = Color(0xFF172B45), fontSize = 16.sp, fontWeight = FontWeight.Bold)
                        Text(errorMessage.orEmpty(), color = Color(0xFF64748B), fontSize = 12.sp)
                        Button(onClick = { refresh() }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF087FE5))) {
                            Text("إعادة المحاولة")
                        }
                    }
                }

                when (selectedTab) {
                    "overview" -> {
                        PortalHero(planName, requestCount, planLimit, projects.size, projectLimit)
                        PortalCard {
                            Text("حساب المطور", color = Color(0xFF172B45), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Text("الحساب: $accountEmail", color = Color(0xFF64748B), fontSize = 12.sp)
                            Text("مشاريعك: ${projects.size} / $projectLimit", color = Color(0xFF64748B), fontSize = 12.sp)
                            Text("مفاتيح API النشطة: ${keys.size}", color = Color(0xFF64748B), fontSize = 12.sp)
                        }
                        PortalCard {
                            Text("ابدأ في دمج HorusMaps", color = Color(0xFF172B45), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Text("أنشئ مشروعًا، ثم أنشئ مفتاح API خاصًا به. المفتاح الكامل يظهر مرة واحدة فقط عند إنشائه.", color = Color(0xFF64748B), fontSize = 12.sp)
                            Button(onClick = { selectedTab = "projects"; showProjectDialog = true }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF087FE5))) {
                                Text("إنشاء مشروع")
                            }
                        }
                    }
                    "apis" -> {
                        PortalCard {
                            Text("كتالوج Horus APIs", color = Color(0xFF172B45), fontSize = 17.sp, fontWeight = FontWeight.Bold)
                            Text("واجهات المطورين المتاحة والمخطط لإطلاقها.", color = Color(0xFF64748B), fontSize = 12.sp)
                        }
                        ApiProductCard("Maps Tiles API", "خرائط وأنماط العرض وطبقات الخريطة", "قيد الإطلاق")
                        ApiProductCard("Geocoding API", "تحويل العناوين والأماكن إلى إحداثيات والعكس", "قيد التطوير")
                        ApiProductCard("Places API", "البحث عن الأماكن والفئات والفروع القريبة", "قيد التطوير")
                        ApiProductCard("Routing API", "حساب المسارات والمسافات وأزمنة الرحلات", "قيد التطوير")
                        PortalCard {
                            Text("اختبار مفتاح API", color = Color(0xFF172B45), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Text("بعد إنشاء المفتاح، اختبر الاتصال باستخدام endpoint التحقق التجريبي.", color = Color(0xFF64748B), fontSize = 12.sp)
                            Text("GET /v1/developer/ping", color = Color(0xFF087FE5), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            Text("Header: X-Horus-API-Key: hr_live_…", color = Color(0xFF64748B), fontSize = 11.sp)
                        }
                    }
                    "projects" -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("مشاريعك", modifier = Modifier.weight(1f), color = Color(0xFF172B45), fontSize = 18.sp, fontWeight = FontWeight.Bold)
                            Button(onClick = { showProjectDialog = true }, enabled = projects.size < projectLimit, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF087FE5))) {
                                Text("مشروع جديد")
                            }
                        }
                        if (projects.isEmpty()) {
                            PortalCard { Text("لسه ما أنشأتش أي مشروع. أنشئ أول مشروع لبدء استخدام مفاتيح API.", color = Color(0xFF64748B), fontSize = 13.sp) }
                        }
                        projects.forEach { project ->
                            PortalCard {
                                Text(project.name, color = Color(0xFF172B45), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                Text(project.domain, color = Color(0xFF64748B), fontSize = 12.sp)
                                Text("معرّف المشروع: ${project.id}", color = Color(0xFF8A98A9), fontSize = 10.sp)
                                Button(
                                    onClick = {
                                        scope.launch {
                                            working = true
                                            val result = safeDeveloperRequest { HorusDeveloperApi.createKey(sessionToken, project.id, "Default key") }
                                            if (result.status in 200..299 && result.body.optBoolean("ok")) {
                                                newlyCreatedKey = result.body.optString("apiKey")
                                                refresh()
                                            } else errorMessage = result.body.optString("error", "تعذر إنشاء المفتاح.")
                                            working = false
                                        }
                                    },
                                    enabled = !working,
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFE5F1FF), contentColor = Color(0xFF1767B2))
                                ) { Text("إنشاء مفتاح API") }
                            }
                        }
                    }
                    "keys" -> {
                        Text("مفاتيح API", color = Color(0xFF172B45), fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        if (keys.isEmpty()) PortalCard { Text("لا توجد مفاتيح حتى الآن. أنشئ مشروعًا ثم أنشئ مفتاحًا له.", color = Color(0xFF64748B), fontSize = 13.sp) }
                        keys.forEach { key ->
                            PortalCard {
                                Text(key.name, color = Color(0xFF172B45), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                                Text(key.prefix + "••••••••", color = Color(0xFF087FE5), fontSize = 12.sp)
                                Text("آخر استخدام: ${key.lastUsedAt ?: "لم يُستخدم"}", color = Color(0xFF8290A2), fontSize = 10.sp)
                                TextButton(onClick = {
                                    scope.launch {
                                        working = true
                                        val result = safeDeveloperRequest { HorusDeveloperApi.revokeKey(sessionToken, key.id) }
                                        if (result.status in 200..299 && result.body.optBoolean("ok")) {
                                            infoMessage = "تم إلغاء المفتاح."
                                            refresh()
                                        } else errorMessage = result.body.optString("error", "تعذر إلغاء المفتاح.")
                                        working = false
                                    }
                                }, enabled = !working) { Text("إلغاء المفتاح", color = Color(0xFFB42318)) }
                            }
                        }
                    }
                    "plans" -> {
                        Text("الخطط والاشتراكات", color = Color(0xFF172B45), fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Text("الأسعار بالدولار الأمريكي. الترقية المدفوعة ستُفتح بعد استكمال دورة الدفع الآمنة.", color = Color(0xFF64748B), fontSize = 11.sp)
                        plans.forEach { plan ->
                            PortalCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(plan.name, color = Color(0xFF172B45), fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                        Text(plan.description, color = Color(0xFF64748B), fontSize = 11.sp)
                                    }
                                    Text(plan.price, color = Color(0xFF087FE5), fontSize = 16.sp, fontWeight = FontWeight.ExtraBold)
                                }
                                Text("${plan.requestLimit} طلب API شهريًا", color = Color(0xFF475569), fontSize = 12.sp)
                                Text("${plan.projectLimit} مشروع", color = Color(0xFF475569), fontSize = 12.sp)
                                Text("${plan.apiKeyLimit} مفتاح API كحد أقصى", color = Color(0xFF475569), fontSize = 12.sp)
                                Button(
                                    onClick = {
                                        scope.launch {
                                            working = true
                                            val result = safeDeveloperRequest { HorusDeveloperApi.requestUpgrade(sessionToken, plan.id) }
                                            infoMessage = result.body.optString("error", "الدفع غير متاح حاليًا.")
                                            working = false
                                        }
                                    },
                                    enabled = false,
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFE5F1FF), contentColor = Color(0xFF1767B2), disabledContainerColor = Color(0xFFE5F1FF), disabledContentColor = Color(0xFF1767B2))
                                ) { Text(if (plan.id.equals(planName, true)) "خطتك الحالية" else "الاشتراك المدفوع سيفتح قريبًا") }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showProjectDialog) {
        AlertDialog(
            onDismissRequest = { showProjectDialog = false },
            title = { Text("إنشاء مشروع جديد", fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(projectName, { projectName = it }, label = { Text("اسم المشروع") }, singleLine = true)
                    OutlinedTextField(projectDomain, { projectDomain = it }, label = { Text("النطاق example.com") }, singleLine = true)
                }
            },
            confirmButton = {
                TextButton(enabled = projectName.isNotBlank() && projectDomain.isNotBlank() && !working, onClick = {
                    scope.launch {
                        working = true
                        val result = safeDeveloperRequest { HorusDeveloperApi.createProject(sessionToken, projectName.trim(), projectDomain.trim()) }
                        if (result.status in 200..299 && result.body.optBoolean("ok")) {
                            showProjectDialog = false
                            projectName = ""
                            projectDomain = ""
                            infoMessage = "تم إنشاء المشروع."
                            refresh()
                        } else errorMessage = result.body.optString("error", "تعذر إنشاء المشروع.")
                        working = false
                    }
                }) { Text("إنشاء") }
            },
            dismissButton = { TextButton(onClick = { showProjectDialog = false }) { Text("إلغاء") } }
        )
    }

    newlyCreatedKey?.let { key ->
        AlertDialog(
            onDismissRequest = { newlyCreatedKey = null },
            title = { Text("مفتاح API الجديد", fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("انسخ المفتاح واحفظه في مكان آمن. لن نعرض قيمته مرة أخرى.")
                    SelectionContainer {
                        Text(key, color = Color(0xFF087FE5), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                }
            },
            confirmButton = { TextButton(onClick = { newlyCreatedKey = null }) { Text("حفظت المفتاح") } }
        )
    }

    infoMessage?.let { message ->
        AlertDialog(
            onDismissRequest = { infoMessage = null },
            title = { Text("Horus Developer") },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { infoMessage = null }) { Text("حسنًا") } }
        )
    }
}

@Composable
private fun PortalHero(
    planName: String,
    requestsUsed: Int,
    requestLimit: Int,
    projectsUsed: Int,
    projectLimit: Int
) {
    val progress = (requestsUsed.toFloat() / requestLimit.coerceAtLeast(1)).coerceIn(0f, 1f)
    Card(
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0D2A48)),
        shape = RoundedCornerShape(24.dp)
    ) {
        Column(
            Modifier.fillMaxWidth().background(
                Brush.linearGradient(listOf(Color(0xFF0D2A48), Color(0xFF1767B2)))
            ).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp)
        ) {
            Text("DEVELOPER DASHBOARD", color = Color(0xFFB9D9F8), fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.4.sp)
            Text(planName, color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.ExtraBold)
            Text("$requestsUsed / $requestLimit API requests", color = Color.White, fontSize = 13.sp)
            androidx.compose.material3.LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth(), color = Color.White, trackColor = Color.White.copy(alpha = 0.22f))
            Text("$projectsUsed / $projectLimit projects", color = Color(0xFFD6E8FA), fontSize = 11.sp)
        }
    }
}

@Composable
private fun PortalCard(content: @Composable () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = Color.White),
        shape = RoundedCornerShape(18.dp),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp)
    ) {
        Column(
            Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) { content() }
    }
}

@Composable
private fun ApiProductCard(title: String, description: String, status: String) {
    PortalCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Surface(Modifier.size(40.dp), shape = RoundedCornerShape(12.dp), color = Color(0xFFEAF3FC)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.Default.Layers, contentDescription = null, tint = Color(0xFF087FE5))
                }
            }
            Column(Modifier.weight(1f).padding(start = 11.dp)) {
                Text(title, color = Color(0xFF172B45), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                Text(description, color = Color(0xFF64748B), fontSize = 10.sp)
            }
            Surface(shape = CircleShape, color = Color(0xFFFFF2D8)) {
                Text(status, Modifier.padding(horizontal = 9.dp, vertical = 5.dp), color = Color(0xFF9A6816), fontSize = 9.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}
