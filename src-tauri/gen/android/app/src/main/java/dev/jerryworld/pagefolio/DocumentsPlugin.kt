package dev.jerryworld.pagefolio

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors

private const val MAX_ENTRIES = 20_000
private const val MAX_DEPTH = 12
private const val MAX_RECEIVED_FILES = 20
private const val RECEIVED_DIRECTORY = "received"
private val IGNORED_DIRECTORIES = setOf("node_modules", "target", "dist", "build", "__pycache__")
private val DOCUMENT_EXTENSIONS = setOf("md", "markdown", "mdown", "mkd", "mdx", "pdf")
private val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp")
private val DOCUMENT_TYPES = arrayOf("application/pdf", "text/markdown", "text/x-markdown", "text/plain", "application/octet-stream")

@InvokeArg
class UriArgs {
  lateinit var uri: String
}

@InvokeArg
class BarsArgs {
  var dark: Boolean = false
  lateinit var color: String
}

@TauriPlugin
class DocumentsPlugin(private val activity: Activity) : Plugin(activity) {
  private val worker = Executors.newFixedThreadPool(3)
  private val resolver: ContentResolver get() = activity.contentResolver
  private var webView: WebView? = null
  private var opened: Intent? = activity.intent

  override fun load(webView: WebView) {
    this.webView = webView
    (activity as AppCompatActivity).onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() = notifyPage("pagefolio-back")
    })
  }

  override fun onNewIntent(intent: Intent) {
    opened = intent
    notifyPage("pagefolio-opened")
  }

  private fun notifyPage(event: String) {
    webView?.evaluateJavascript("window.dispatchEvent(new Event('$event'))", null)
  }

  private fun inBackground(invoke: Invoke, work: () -> JSObject) {
    worker.execute {
      try {
        invoke.resolve(work())
      } catch (error: Exception) {
        invoke.reject(error.message ?: error.javaClass.simpleName)
      }
    }
  }

  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "folderPicked")
  }

  @ActivityCallback
  fun folderPicked(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolve(JSObject())
    inBackground(invoke) {
      resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      val root = DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri))
      described(uri, nameOf(root))
    }
  }

  @Command
  fun openDownloads(invoke: Invoke) {
    // Android 10 까지는 시스템 창에서 다운로드 폴더를 고를 수 있다
    if (Build.VERSION.SDK_INT < 30) return pickFolder(invoke)
    if (Environment.isExternalStorageManager()) return invoke.resolve(downloads())
    val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${activity.packageName}"))
    startActivityForResult(invoke, intent, "downloadsAllowed")
  }

  // 설정 화면은 허용해도 취소로 끝나므로 결과 값 대신 권한을 다시 본다
  @ActivityCallback
  fun downloadsAllowed(invoke: Invoke, result: ActivityResult) {
    val allowed = Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager()
    invoke.resolve(if (allowed) downloads() else JSObject().apply { put("denied", true) })
  }

  private fun downloadsDirectory() = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).canonicalFile

  private fun downloads() = described(Uri.fromFile(downloadsDirectory()), "다운로드")

  @Command
  fun pickFile(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*")
      .putExtra(Intent.EXTRA_MIME_TYPES, DOCUMENT_TYPES)
    startActivityForResult(invoke, intent, "filePicked")
  }

  @ActivityCallback
  fun filePicked(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolve(JSObject())
    inBackground(invoke) {
      resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      described(uri, nameOf(uri))
    }
  }

  private fun described(uri: Uri, name: String) = JSObject().apply {
    put("uri", uri.toString())
    put("name", name)
  }

  private fun nameOf(uri: Uri): String =
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) cursor.getString(0) else null
    } ?: uri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':') ?: "문서"

  @Command
  fun forgetFolder(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(UriArgs::class.java).uri)
    inBackground(invoke) {
      // 이미 시스템 설정에서 거둬 간 권한이면 놓을 것이 없다
      runCatching { resolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
      JSObject()
    }
  }

  @Command
  fun listFolder(invoke: Invoke) {
    val tree = Uri.parse(invoke.parseArgs(UriArgs::class.java).uri)
    inBackground(invoke) {
      val budget = intArrayOf(MAX_ENTRIES)
      val items = if (tree.scheme == ContentResolver.SCHEME_FILE) {
        val directory = File(tree.path ?: "").canonicalFile
        require(directory == downloadsDirectory()) { "열 수 없는 위치입니다" }
        filesIn(directory, 0, budget)
      } else {
        children(tree, DocumentsContract.getTreeDocumentId(tree), 0, budget)
      }
      JSObject().apply {
        put("items", items)
        put("truncated", budget[0] <= 0)
      }
    }
  }

  private fun filesIn(directory: File, depth: Int, budget: IntArray): JSArray {
    val items = JSArray()
    val entries = directory.listFiles() ?: throw IllegalStateException("폴더를 읽을 수 없습니다")
    for (entry in entries) {
      if (budget[0] <= 0) break
      if (entry.name.startsWith(".")) continue
      budget[0] -= 1
      if (entry.isDirectory) {
        if (entry.name in IGNORED_DIRECTORIES || depth >= MAX_DEPTH) continue
        val nested = filesIn(entry, depth + 1, budget)
        if (nested.length() > 0) items.put(JSObject().apply { put("name", entry.name); put("children", nested) })
      } else if (isListed(entry.name)) {
        items.put(described(Uri.fromFile(entry), entry.name).apply { put("modified", entry.lastModified()) })
      }
    }
    return items
  }

  private fun isListed(name: String): Boolean {
    val extension = name.substringAfterLast('.', "").lowercase()
    return extension in DOCUMENT_EXTENSIONS || extension in IMAGE_EXTENSIONS
  }

  private fun children(tree: Uri, parent: String, depth: Int, budget: IntArray): JSArray {
    val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_LAST_MODIFIED)
    val items = JSArray()
    val directories = mutableListOf<Pair<String, String>>()
    val cursor = resolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent), columns, null, null, null)
      ?: throw IllegalStateException("폴더를 읽을 수 없습니다")
    cursor.use {
      while (it.moveToNext() && budget[0] > 0) {
        val id = it.getString(0) ?: continue
        val name = it.getString(1) ?: continue
        if (name.startsWith(".")) continue
        budget[0] -= 1
        if (it.getString(2) == Document.MIME_TYPE_DIR) {
          if (name !in IGNORED_DIRECTORIES && depth < MAX_DEPTH) directories.add(id to name)
          continue
        }
        if (!isListed(name)) continue
        items.put(described(DocumentsContract.buildDocumentUriUsingTree(tree, id), name).apply { put("modified", it.getLong(3)) })
      }
    }
    for ((id, name) in directories) {
      val nested = children(tree, id, depth + 1, budget)
      if (nested.length() > 0) items.put(JSObject().apply { put("name", name); put("children", nested) })
    }
    return items
  }

  @Command
  fun openDocument(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(UriArgs::class.java).uri)
    inBackground(invoke) {
      val descriptor = if (uri.scheme == ContentResolver.SCHEME_FILE) {
        val file = File(uri.path ?: "").canonicalFile
        require(file.parentFile == receivedDirectory() || file.startsWith(downloadsDirectory())) { "열 수 없는 위치입니다" }
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
      } else {
        resolver.openFileDescriptor(uri, "r") ?: throw IllegalStateException("파일을 열 수 없습니다")
      }
      JSObject().apply { put("descriptor", descriptor.detachFd()) }
    }
  }

  private fun receivedDirectory() = File(activity.filesDir, RECEIVED_DIRECTORY).canonicalFile

  @Command
  fun takeOpened(invoke: Invoke) {
    val intent = opened
    opened = null
    val uri = intent?.takeIf { it.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0 }?.let(::documentOf)
    if (uri == null || uri.scheme != ContentResolver.SCHEME_CONTENT) return invoke.resolve(JSObject())
    inBackground(invoke) { receive(uri, intent.type ?: resolver.getType(uri)) }
  }

  private fun documentOf(intent: Intent): Uri? = when (intent.action) {
    Intent.ACTION_VIEW -> intent.data
    Intent.ACTION_SEND ->
      if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
    else -> null
  }

  // 다른 앱이 넘긴 주소는 앱이 꺼지면 다시 못 열므로, 최근 문서에서도 열리게 앱 안에 복사해 둔다
  private fun receive(uri: Uri, type: String?): JSObject {
    val shown = nameOf(uri).replace(Regex("[/\\\\\\u0000]"), "_").trimStart('.').ifEmpty { "문서" }
    val extension = shown.substringAfterLast('.', "").lowercase()
    val name = when {
      extension in DOCUMENT_EXTENSIONS -> shown
      type == "application/pdf" -> "$shown.pdf"
      extension == "txt" || type?.startsWith("text/") == true || type == "application/octet-stream" -> "$shown.md"
      else -> throw IllegalArgumentException("열 수 없는 형식입니다: $shown")
    }
    val directory = receivedDirectory().apply { mkdirs() }
    val target = File(directory, name)
    val temporary = File.createTempFile("incoming", null, activity.cacheDir)
    try {
      (resolver.openInputStream(uri) ?: throw IllegalStateException("파일을 읽을 수 없습니다")).use { input ->
        temporary.outputStream().use { input.copyTo(it) }
      }
      temporary.copyTo(target, overwrite = true)
    } finally {
      temporary.delete()
    }
    directory.listFiles()?.sortedByDescending { it.lastModified() }?.drop(MAX_RECEIVED_FILES)?.forEach { it.delete() }
    return described(Uri.fromFile(target), name)
  }

  @Command
  fun setBars(invoke: Invoke) {
    val args = invoke.parseArgs(BarsArgs::class.java)
    activity.runOnUiThread {
      activity.findViewById<View>(android.R.id.content).setBackgroundColor(Color.parseColor(args.color))
      WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = !args.dark
        isAppearanceLightNavigationBars = !args.dark
      }
      invoke.resolve()
    }
  }

  @Command
  fun leave(invoke: Invoke) {
    activity.runOnUiThread {
      activity.moveTaskToBack(true)
      invoke.resolve()
    }
  }
}
