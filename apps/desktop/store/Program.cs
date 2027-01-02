using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Windows.Services.Store;

// This process runs inside the AppX package. Store dialogs must be requested on a
// UI thread with a message loop and associated with the desktop window.
internal static class Program
{
    [ComImport, Guid("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithWindow
    {
        void Initialize(IntPtr hwnd);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 2 || !long.TryParse(args[1], out var hwnd) || hwnd == 0 ||
            (args[0] != "check" && args[0] != "install")) return 1;

        int exitCode = 1;
        EventHandler start = null;
        start = async (sender, e) =>
        {
            Application.Idle -= start;
            try
            {
                var store = StoreContext.GetDefault();
                ((IInitializeWithWindow)(object)store).Initialize(new IntPtr(hwnd));
                var updates = await store.GetAppAndOptionalStorePackageUpdatesAsync();
                if (updates.Count == 0) Console.WriteLine("none");
                else if (args[0] == "check") Console.WriteLine("available");
                else
                {
                    var result = await store.RequestDownloadAndInstallStorePackageUpdatesAsync(updates);
                    switch (result.OverallState)
                    {
                        case StorePackageUpdateState.Completed: Console.WriteLine("completed"); break;
                        case StorePackageUpdateState.Canceled: Console.WriteLine("canceled"); break;
                        default: return;
                    }
                }
                exitCode = 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error.HResult); }
            finally { Application.ExitThread(); }
        };
        System.Threading.SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
        Application.Idle += start;
        Application.Run();
        return exitCode;
    }
}
