using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Launcher
{
    private static readonly string DataRoot = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RabbitHole", "Data");

    [STAThread]
    private static int Main(string[] args)
    {
        bool check = args.Length == 2 && args[0] == "--check";
        string lan = args.Length == 2 && args[0] == "--lan" ? args[1] : null;
        try
        {
            if (!check && args.Length != 0 && (lan == null || !Regex.IsMatch(lan, @"\A[0-9.]+/[0-9]{1,2}\z")))
                throw new ArgumentException("Usage: RabbitHole.exe [--lan IPV4_SUBNET]");
            if (check)
                return Run(Path.GetFullPath(args[1]), null, true);

            bool acquired;
            using (var gate = new Mutex(true, @"Local\RabbitHole.Workbench", out acquired))
            {
                if (!acquired)
                {
                    string urlPath = Path.Combine(DataRoot, "launch-url.txt");
                    if (File.Exists(urlPath))
                        OpenBrowser(ParseLocalUrl(File.ReadAllText(urlPath)));
                    else
                        MessageBox.Show("The workbench is starting. Look for its tray icon.", "RABBIT//HOLE");
                    return 0;
                }
                try { return Run(DataRoot, lan, false); }
                finally { gate.ReleaseMutex(); }
            }
        }
        catch (Exception error)
        {
            if (check)
                File.WriteAllText(Path.Combine(args[1], "launcher-error.log"), error.ToString());
            else
                MessageBox.Show(error.Message, "RABBIT//HOLE", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static int Run(string data, string lan, bool check)
    {
        Directory.CreateDirectory(data);
        string root = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        string urlPath = Path.Combine(data, "launch-url.txt");
        string logPath = Path.Combine(data, "launcher-error.log");
        var info = new ProcessStartInfo(Path.Combine(root, "runtime", "python.exe"));
        info.WorkingDirectory = root;
        info.Arguments = "-X utf8 -B app.py --stop-on-stdin --data-dir \"" + data + "\" --port " +
            (lan == null ? "0" : "4783 --lan " + lan) + (check ? " --no-example" : "");
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        using (var server = Process.Start(info))
        {
            server.ErrorDataReceived += (sender, e) => {
                if (e.Data != null) File.AppendAllText(logPath, e.Data + Environment.NewLine);
            };
            server.BeginErrorReadLine();
            try
            {
                Task<string> firstLine = server.StandardOutput.ReadLineAsync();
                if (!firstLine.Wait(TimeSpan.FromSeconds(15)) || firstLine.Result == null)
                    throw new InvalidOperationException("The workbench could not start. See " + logPath);
                Uri url = ParseLocalUrl(firstLine.Result.Replace("RABBIT//HOLE ", ""));
                Task<string> output = server.StandardOutput.ReadToEndAsync();
                if (check)
                {
                    var request = WebRequest.CreateHttp(new Uri(url, "api/health"));
                    request.Proxy = null;
                    request.Timeout = 5000;
                    using (var response = (HttpWebResponse)request.GetResponse())
                        if (response.StatusCode != HttpStatusCode.OK) return 1;
                    return 0;
                }

                File.WriteAllText(urlPath, url.AbsoluteUri);
                using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
                using (var tray = new NotifyIcon())
                using (var menu = new ContextMenuStrip())
                using (var monitor = new System.Windows.Forms.Timer { Interval = 1000 })
                {
                    tray.Icon = icon;
                    tray.Text = "RABBIT//HOLE";
                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += (sender, e) => OpenBrowser(url);
                    menu.Items.Add("Open workbench", null, (sender, e) => OpenBrowser(url));
                    menu.Items.Add("Stop workbench", null, (sender, e) => Application.ExitThread());
                    monitor.Tick += (sender, e) => { if (server.HasExited) Application.ExitThread(); };
                    tray.Visible = true;
                    monitor.Start();
                    OpenBrowser(url);
                    Application.Run();
                }
                return 0;
            }
            finally
            {
                if (File.Exists(urlPath)) File.Delete(urlPath);
                if (!server.HasExited)
                {
                    server.StandardInput.Close();
                    if (!server.WaitForExit(5000)) server.Kill();
                }
                server.WaitForExit();
            }
        }
    }

    private static Uri ParseLocalUrl(string value)
    {
        Uri url;
        if (!Uri.TryCreate(value.Trim(), UriKind.Absolute, out url) ||
            url.Scheme != "http" || url.Host != "127.0.0.1" || url.AbsolutePath != "/")
            throw new InvalidOperationException("The workbench returned an unexpected address.");
        return url;
    }

    private static void OpenBrowser(Uri url)
    {
        try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
        catch (Exception) { MessageBox.Show("Open " + url.AbsoluteUri + " in your browser.", "RABBIT//HOLE"); }
    }
}
