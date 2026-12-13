package pro.stompstation.desktop

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * USB host policy for the Rust transport. Kotlin owns enumeration, runtime
 * permission, and the UsbDeviceConnection lifetime; Rust receives the raw fd
 * and claims the interfaces through nusb.
 */
object UsbSerialBridge {
  private const val ACTION_USB_PERMISSION = "pro.stompstation.desktop.USB_PERMISSION"
  private const val PERMISSION_WAIT_MS = 30_000L

  private var context: Context? = null
  private var manager: UsbManager? = null
  private var receiverRegistered = false

  private val connections = ConcurrentHashMap<String, UsbDeviceConnection>()
  private val permissionFutures = ConcurrentHashMap<String, CompletableFuture<Boolean>>()

  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
      when (intent.action) {
        ACTION_USB_PERMISSION -> {
          val device = deviceFromIntent(intent)
          val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
          device?.deviceName?.let { permissionFutures[it]?.complete(granted) }
        }
        UsbManager.ACTION_USB_DEVICE_DETACHED -> {
          val name = deviceFromIntent(intent)?.deviceName
          if (name != null) {
            closeDeviceFd(name)
            permissionFutures.remove(name)?.complete(false)
          }
        }
      }
    }
  }

  @JvmStatic
  fun init(appContext: Context) {
    context = appContext.applicationContext
    manager = appContext.applicationContext.getSystemService(Context.USB_SERVICE) as? UsbManager
    if (receiverRegistered) return
    val filter = IntentFilter(ACTION_USB_PERMISSION).apply {
      addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
      addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
    }
    try {
      ContextCompat.registerReceiver(
        appContext.applicationContext,
        receiver,
        filter,
        ContextCompat.RECEIVER_EXPORTED,
      )
      receiverRegistered = true
    } catch (_: Exception) {
      // Enumeration still works; opening will report the permission failure.
    }
  }

  @JvmStatic
  fun enumerateJson(): String {
    val usb = manager ?: return JSONObject().put("ports", JSONObject()).toString()
    val ports = JSONObject()
    for (device in usb.deviceList.values) {
      // Hubs, keyboards, storage, and other unrelated host devices must not
      // appear as serial ports or trigger a permission prompt at launch.
      if (!isSerialCapable(device)) continue
      try {
        ports.put(device.deviceName, deviceInfo(device))
      } catch (_: Exception) {
        // Skip one unreadable device rather than hiding the rest.
      }
    }
    return JSONObject().put("ports", ports).toString()
  }

  @JvmStatic
  fun openDeviceFd(deviceName: String, requestPermission: Boolean): Int {
    connections[deviceName]?.let { return it.fileDescriptor }
    val usb = manager ?: throw IOException("no UsbManager")
    val device = usb.deviceList.values.find { it.deviceName == deviceName }
      ?: throw IOException("USB device not found: $deviceName")
    if (!usb.hasPermission(device)) {
      if (!requestPermission) {
        throw IOException("USB permission is not granted for $deviceName")
      }
      requestPermission(usb, device)
    }
    // Do NOT claim interfaces here. The Rust nusb transport owns claiming;
    // pre-claiming makes the duplicated fd report "io interface is busy".
    val connection = usb.openDevice(device)
      ?: throw IOException("could not open USB device: $deviceName")
    connections[deviceName] = connection
    return connection.fileDescriptor
  }

  @JvmStatic
  fun closeDeviceFd(deviceName: String) {
    connections.remove(deviceName)?.close()
  }

  private fun requestPermission(usb: UsbManager, device: UsbDevice) {
    val appContext = context ?: throw IOException("no Android context")
    val name = device.deviceName
    val future = CompletableFuture<Boolean>()
    permissionFutures[name] = future
    try {
      val intent = Intent(ACTION_USB_PERMISSION).apply { setPackage(appContext.packageName) }
      val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val pending = PendingIntent.getBroadcast(appContext, 0, intent, flags)
      usb.requestPermission(device, pending)
      val granted = try {
        future.get(PERMISSION_WAIT_MS, TimeUnit.MILLISECONDS)
      } catch (_: Exception) {
        false
      }
      if (!granted) throw IOException("USB permission denied for $name")
    } finally {
      permissionFutures.remove(name, future)
    }
  }

  private fun isSerialCapable(device: UsbDevice): Boolean {
    for (index in 0 until device.interfaceCount) {
      when (device.getInterface(index).interfaceClass) {
        0x02, 0x0A, 0xFF -> return true
      }
    }
    return false
  }

  private fun deviceInfo(device: UsbDevice): JSONObject {
    fun safe(block: () -> String?): String = try {
      block() ?: ""
    } catch (_: SecurityException) {
      ""
    }
    val interfaces = JSONArray()
    for (index in 0 until device.interfaceCount) {
      val iface = device.getInterface(index)
      interfaces.put(
        JSONObject()
          .put("id", iface.id)
          .put("class", iface.interfaceClass)
          .put("subclass", iface.interfaceSubclass)
          .put("protocol", iface.interfaceProtocol),
      )
    }
    return JSONObject()
      .put("type", "Usb")
      .put("vid", "0x%04X".format(device.vendorId))
      .put("pid", "0x%04X".format(device.productId))
      .put("manufacturer", safe { device.manufacturerName })
      .put("product", safe { device.productName })
      .put("serial_number", safe { device.serialNumber })
      .put("interfaces", interfaces)
  }

  private fun deviceFromIntent(intent: Intent): UsbDevice? =
    if (Build.VERSION.SDK_INT >= 33) {
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
    }
}
